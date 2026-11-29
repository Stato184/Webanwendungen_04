import { Injectable, computed, signal } from '@angular/core';
import {
  FieldDoc, FieldState, GRID_SIZE, MAX_BATCH, PlayerDoc, ROUND_MS, TEAM_COUNT,
  evaluate, fieldIdFromIndex, scoreboard, teamKey, winners,
} from './rules';

export type Phase = 'lobby' | 'playing' | 'ended';
export type EndReason = 'time' | 'full';
type BotStyle = 'random' | 'focus' | 'attack';

interface Bot {
  name: string;
  team: number;
  rate: number;      // Tipps pro Sekunde
  style: BotStyle;
  carry: number;     // Bruchteil-Tipps zwischen den Ticks
  target: number;    // Zielfeld (Index) für 'focus'
}

const CELLS = GRID_SIZE * GRID_SIZE;
const BOT_TICK_MS = 100;

/**
 * Lokale Spiel-Engine (ohne Firebase). Hält denselben Zustand, den später
 * Firestore liefern wird: Raum (createdAt/endsAt), Spieler, 144 FieldDocs.
 */
@Injectable({ providedIn: 'root' })
export class LocalGameService {
  readonly phase = signal<Phase>('lobby');
  readonly endReason = signal<EndReason>('time');
  readonly myName = signal('');
  readonly myTeam = signal(0);
  readonly createdAt = signal(0);
  readonly endsAt = signal(0);
  readonly now = signal(Date.now());

  readonly fields = signal<FieldDoc[]>(this.emptyFields());
  readonly players = signal<PlayerDoc[]>([]);
  readonly myTaps = signal<ReadonlySet<number>>(new Set());
  readonly myTapCount = signal(0);

  readonly remainingMs = computed(() => Math.max(0, this.endsAt() - this.now()));
  readonly states = computed<FieldState[]>(() => this.fields().map((f) => evaluate(f)));
  readonly scores = computed(() => scoreboard(this.states()));
  readonly winnerTeams = computed(() => winners(this.scores()));
  readonly playersPerTeam = computed(() => {
    const n = [0, 0, 0, 0];
    for (const p of this.players()) n[p.team]++;
    return n;
  });

  private bots: Bot[] = [];
  private clockTimer?: ReturnType<typeof setInterval>;
  private botTimer?: ReturnType<typeof setInterval>;

  /** Raum anlegen und Spiel starten. */
  start(name: string, team: number): void {
    this.stopTimers();
    const created = Date.now();
    this.myName.set(name.trim() || 'Spieler');
    this.myTeam.set(team);
    this.createdAt.set(created);
    this.endsAt.set(created + ROUND_MS);
    this.now.set(created);
    this.endReason.set('time');
    this.fields.set(this.emptyFields());
    this.myTaps.set(new Set());
    this.myTapCount.set(0);

    this.bots = this.createBots(team);
    const players: PlayerDoc[] = [
      { name: this.myName(), team, joinedAt: created },
      ...this.bots.map((b) => ({ name: b.name, team: b.team, joinedAt: created })),
    ];
    this.players.set(players);
    this.phase.set('playing');

    this.clockTimer = setInterval(() => this.tickClock(), 200);
    this.botTimer = setInterval(() => this.tickBots(), BOT_TICK_MS);
  }

  /** Tipp des menschlichen Spielers. Gibt true zurück, wenn der Tipp zählte. */
  tap(index: number): boolean {
    if (this.phase() !== 'playing' || Date.now() >= this.endsAt()) return false;
    const applied = this.applyTaps([{ index, team: this.myTeam(), n: 1 }]);
    if (applied === 0) return false;

    this.myTapCount.update((n) => n + 1);
    if (!this.myTaps().has(index)) {
      this.myTaps.update((s) => new Set(s).add(index));
    }
    return true;
  }

  /** Zurück in die Lobby. */
  reset(): void {
    this.stopTimers();
    this.phase.set('lobby');
  }

  // ---------------------------------------------------------------- intern

  private emptyFields(): FieldDoc[] {
    return Array.from({ length: CELLS }, () => ({}));
  }

  /**
   * Wendet mehrere Tipps in einem Rutsch an (ein Signal-Update).
   * Tipps auf endgültig gewonnene Felder werden verworfen.
   * n wird wie später bei increment(n) auf höchstens MAX_BATCH begrenzt.
   * Sind danach alle Felder endgültig vergeben, endet das Spiel sofort.
   */
  private applyTaps(taps: { index: number; team: number; n: number }[]): number {
    const next = this.fields().slice();
    let applied = 0;
    for (const t of taps) {
      const doc = next[t.index];
      if (evaluate(doc).locked) continue;
      const key = teamKey(t.team);
      const n = Math.min(t.n, MAX_BATCH);
      next[t.index] = { ...doc, [key]: (doc[key] ?? 0) + n };
      applied += n;
    }
    if (applied > 0) {
      this.fields.set(next);
      if (next.every((d) => evaluate(d).locked)) this.end('full');
    }
    return applied;
  }

  private tickClock(): void {
    const now = Date.now();
    this.now.set(now);
    if (now >= this.endsAt()) this.end('time');
  }

  private end(reason: EndReason): void {
    if (this.phase() === 'ended') return;
    this.stopTimers();
    this.endReason.set(reason);
    // Bei Zeitablauf exakt auf 0:00, bei vorzeitigem Ende die echte Restzeit.
    this.now.set(reason === 'time' ? this.endsAt() : Date.now());
    this.phase.set('ended');
  }

  private stopTimers(): void {
    clearInterval(this.clockTimer);
    clearInterval(this.botTimer);
    this.clockTimer = undefined;
    this.botTimer = undefined;
  }

  // ------------------------------------------------------------------ Bots

  private createBots(myTeam: number): Bot[] {
    const styles: BotStyle[] = ['focus', 'attack', 'random'];
    const bots: Bot[] = [];
    for (let team = 0; team < TEAM_COUNT; team++) {
      const count = team === myTeam ? 2 : 3;
      for (let i = 0; i < count; i++) {
        bots.push({
          name: `Bot ${team}-${i + 1}`,
          team,
          rate: 3 + Math.random() * 5,
          style: styles[i % styles.length],
          carry: 0,
          target: Math.floor(Math.random() * CELLS),
        });
      }
    }
    return bots;
  }

  private tickBots(): void {
    if (this.phase() !== 'playing') return;
    if (Date.now() >= this.endsAt()) return;

    const states = this.states();
    const taps: { index: number; team: number; n: number }[] = [];

    for (const bot of this.bots) {
      bot.carry += (bot.rate * BOT_TICK_MS) / 1000;
      const n = Math.floor(bot.carry);
      bot.carry -= n;
      for (let i = 0; i < n; i++) {
        taps.push({ index: this.pickTarget(bot, states), team: bot.team, n: 1 });
      }
    }
    if (taps.length > 0) this.applyTaps(taps);
  }

  private pickTarget(bot: Bot, states: FieldState[]): number {
    switch (bot.style) {
      case 'focus': {
        if (states[bot.target].locked) {
          bot.target = this.randomOpenCell(states);
        }
        return bot.target;
      }
      case 'attack': {
        // Aus ein paar Zufallsfeldern das umkämpfteste wählen,
        // auf dem das eigene Team noch nicht führt.
        let best = -1;
        let bestGap = Infinity;
        for (let k = 0; k < 8; k++) {
          const idx = this.randomOpenCell(states);
          const st = states[idx];
          if (st.owner === bot.team) continue;
          const gap = Math.max(...st.counts) - st.counts[bot.team];
          if (gap < bestGap) { bestGap = gap; best = idx; }
        }
        return best >= 0 ? best : this.randomOpenCell(states);
      }
      default:
        return this.randomOpenCell(states);
    }
  }

  private randomOpenCell(states: FieldState[]): number {
    for (let tries = 0; tries < 20; tries++) {
      const idx = Math.floor(Math.random() * CELLS);
      if (!states[idx].locked) return idx;
    }
    return Math.floor(Math.random() * CELLS);
  }
}

export { fieldIdFromIndex };