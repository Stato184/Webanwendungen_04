import { Injectable, computed, signal } from '@angular/core';
import { signInAnonymously } from 'firebase/auth';
import {
  Timestamp, Unsubscribe, collection, doc, getDocFromServer, increment,
  onSnapshot, serverTimestamp, setDoc,
} from 'firebase/firestore';
import { auth, db } from '../firebase/firebase';
import { EndReason, GameApi, Phase } from './game-api';
import {
  FieldDoc, FieldState, GRID_SIZE, MAX_BATCH, MAX_NAME_LENGTH, PlayerDoc, ROUND_MS,
  evaluate, fieldIdFromIndex, indexFromFieldId, scoreboard, teamKey, winners,
} from './rules';

const CELLS = GRID_SIZE * GRID_SIZE;
const FLUSH_MS = 250; // so lange dürfen Tipps gesammelt werden

/** Der Raum existiert, aber die Runde ist schon vorbei. */
export class RoomEndedError extends Error {
  constructor() {
    super('Dieser Raum ist bereits beendet.');
  }
}

/**
 * Online-Spiel über Firestore (Datenmodell laut Spezifikation):
 *   rooms/{code}                 createdAt, endsAt
 *   rooms/{code}/players/{uid}   name, team, joinedAt
 *   rooms/{code}/fields/{x_y}    t0..t3
 */
@Injectable({ providedIn: 'root' })
export class OnlineGameService implements GameApi {
  readonly phase = signal<Phase>('lobby');
  readonly endReason = signal<EndReason>('time');
  readonly myName = signal('');
  readonly myTeam = signal(0);
  readonly roomCode = signal('');
  readonly endsAt = signal(0);
  readonly now = signal(Date.now());
  readonly syncError = signal<string | null>(null);

  readonly players = signal<PlayerDoc[]>([]);
  readonly fields = signal<FieldDoc[]>(this.emptyFields());
  readonly states = signal<FieldState[]>(this.emptyFields().map((f) => evaluate(f)));
  readonly myTaps = signal<ReadonlySet<number>>(new Set());
  readonly myTapCount = signal(0);

  readonly remainingMs = computed(() => Math.max(0, this.endsAt() - this.now()));
  readonly scores = computed(() => scoreboard(this.states()));
  readonly winnerTeams = computed(() => winners(this.scores()));
  readonly playersPerTeam = computed(() => {
    const n = [0, 0, 0, 0];
    for (const p of this.players()) n[p.team]++;
    return n;
  });

  // Rohdaten vom Server (inkl. Firestore-Latenzkompensation)
  private server: FieldDoc[] = this.emptyFields();
  private lastLeader: (number | null)[] = new Array(CELLS).fill(null);
  private buffer: number[] = new Array(CELLS).fill(0);   // gesammelt, noch nicht gesendet
  private flushing: number[] = new Array(CELLS).fill(0); // gesendet, noch nicht im Snapshot
  private offset = 0;                                     // Serverzeit - Geräteuhr
  private unsubs: Unsubscribe[] = [];
  private clockTimer?: ReturnType<typeof setInterval>;
  private flushTimer?: ReturnType<typeof setTimeout>;

  // ------------------------------------------------------------ Beitreten

  /** Anmelden, Raum anlegen oder betreten, Spieler anlegen, Listener starten. */
  async join(rawCode: string, rawName: string, team: number): Promise<void> {
    const code = rawCode; // bereits normalisiert und geprüft (siehe App)
    const name = rawName.trim().slice(0, MAX_NAME_LENGTH) || 'Spieler';
    this.leave();

    const uid = await this.ensureUser();

    // --- Raum: wer zuerst kommt, legt ihn an
    const roomRef = doc(db, 'rooms', code);
    let room = await getDocFromServer(roomRef);
    if (!room.exists()) {
      let createError: unknown;
      try {
        await setDoc(roomRef, {
          createdAt: serverTimestamp(),
          endsAt: Timestamp.fromMillis(Date.now() + ROUND_MS),
        });
      } catch (e) {
        createError = e; // evtl. hat gerade jemand anderes den Raum angelegt
      }
      room = await getDocFromServer(roomRef);
      if (!room.exists()) throw createError ?? new Error('Raum konnte nicht angelegt werden.');
    }
    const endsAt = (room.data()['endsAt'] as Timestamp).toMillis();
    if (endsAt <= Date.now()) throw new RoomEndedError();

    // --- Spieler: unveränderlich, bei Wiederbeitritt wird der vorhandene verwendet
    const playerRef = doc(db, 'rooms', code, 'players', uid);
    let player = await getDocFromServer(playerRef);
    if (!player.exists()) {
      const t0 = Date.now();
      await setDoc(playerRef, { name, team, joinedAt: serverTimestamp() });
      const t1 = Date.now();
      player = await getDocFromServer(playerRef);
      const joined = (player.data()?.['joinedAt'] as Timestamp).toMillis();
      this.offset = joined - (t0 + t1) / 2; // Abweichung der Geräteuhr zur Serverzeit
    }
    if (endsAt <= Date.now() + this.offset) throw new RoomEndedError();

    const p = player.data()!;
    this.myName.set(String(p['name']));
    this.myTeam.set(Number(p['team']));
    this.roomCode.set(code);
    this.endsAt.set(endsAt);
    this.now.set(Date.now() + this.offset);
    this.myTaps.set(new Set());
    this.myTapCount.set(0);
    this.endReason.set('time');
    this.syncError.set(null);
    this.resetArrays();
    this.rebuild();

    this.subscribe(code);
    this.phase.set('playing');
    this.clockTimer = setInterval(() => this.tickClock(), 200);
  }

  // ----------------------------------------------------------------- Tippen

  /** Sofortige Rückmeldung lokal, Senden gesammelt als increment(n ≤ 10). */
  tap(index: number): boolean {
    if (this.phase() !== 'playing' || this.remainingMs() <= 0) return false;
    if (this.states()[index].locked) return false;

    this.buffer[index]++;
    this.myTapCount.update((n) => n + 1);
    if (!this.myTaps().has(index)) this.myTaps.update((s) => new Set(s).add(index));
    this.rebuild();

    if (this.buffer[index] >= MAX_BATCH) this.flushCell(index);
    else this.scheduleFlush();
    return true;
  }

  /** Raum verlassen, zurück in die Lobby. */
  reset(): void {
    this.leave();
  }

  // ----------------------------------------------------------------- intern

  private emptyFields(): FieldDoc[] {
    return Array.from({ length: CELLS }, () => ({}));
  }

  private resetArrays(): void {
    this.server = this.emptyFields();
    this.lastLeader = new Array(CELLS).fill(null);
    this.buffer = new Array(CELLS).fill(0);
    this.flushing = new Array(CELLS).fill(0);
    this.players.set([]);
  }

  private async ensureUser(): Promise<string> {
    await auth.authStateReady();
    if (!auth.currentUser) await signInAnonymously(auth);
    return auth.currentUser!.uid;
  }

  private subscribe(code: string): void {
    const onError = (e: unknown) => this.syncError.set(`Synchronisation gestört: ${(e as Error).message}`);

    this.unsubs.push(
      onSnapshot(
        collection(db, 'rooms', code, 'players'),
        (snap) => {
          this.syncError.set(null);
          const list: PlayerDoc[] = [];
          for (const d of snap.docs) {
            const x = d.data({ serverTimestamps: 'estimate' });
            const team = Number(x['team']);
            if (!(team >= 0 && team <= 3)) continue;
            list.push({
              name: String(x['name'] ?? ''),
              team,
              joinedAt: (x['joinedAt'] as Timestamp | null)?.toMillis?.() ?? 0,
            });
          }
          this.players.set(list);
        },
        onError,
      ),
    );

    this.unsubs.push(
      onSnapshot(
        collection(db, 'rooms', code, 'fields'),
        (snap) => {
          this.syncError.set(null);
          for (const ch of snap.docChanges()) {
            const idx = indexFromFieldId(ch.doc.id);
            if (idx < 0) continue;
            if (ch.type === 'removed') {
              this.server[idx] = {};
            } else {
              const x = ch.doc.data();
              this.server[idx] = {
                t0: Number(x['t0']) || 0,
                t1: Number(x['t1']) || 0,
                t2: Number(x['t2']) || 0,
                t3: Number(x['t3']) || 0,
              };
            }
            // Das lokale Echo unseres Schreibvorgangs ist im Snapshot enthalten.
            if (ch.doc.metadata.hasPendingWrites) this.flushing[idx] = 0;
          }
          this.rebuild();

          // Alle 144 Felder endgültig vergeben -> Spiel vorzeitig beenden
          if (this.phase() === 'playing' && this.server.every((d) => evaluate(d).locked)) {
            this.end('full');
          }
        },
        onError,
      ),
    );
  }

  /**
   * Anzeige = Server-Stand (inkl. eigener, noch unbestätigter Schreibvorgänge)
   * + eigene, noch nicht gesendete Tipps. So reagiert die Oberfläche sofort.
   */
  private rebuild(): void {
    const key = teamKey(this.myTeam());
    const view: FieldDoc[] = new Array(CELLS);
    const st: FieldState[] = new Array(CELLS);
    for (let i = 0; i < CELLS; i++) {
      const d = this.server[i];
      const extra = this.buffer[i] + this.flushing[i];
      const v: FieldDoc = extra > 0 ? { ...d, [key]: (d[key] ?? 0) + extra } : d;
      const s = evaluate(v, this.lastLeader[i]);
      if (s.owner !== null) this.lastLeader[i] = s.owner; // "letzter Führender"
      view[i] = v;
      st[i] = s;
    }
    this.fields.set(view);
    this.states.set(st);
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      for (let i = 0; i < CELLS; i++) this.flushCell(i);
    }, FLUSH_MS);
  }

  /** Sendet die gesammelten Tipps eines Feldes als increment(n), n ≤ 10. */
  private flushCell(i: number): void {
    const n = Math.min(this.buffer[i], MAX_BATCH);
    if (n <= 0) return;
    this.buffer[i] -= n;
    this.flushing[i] += n;

    const ref = doc(db, 'rooms', this.roomCode(), 'fields', fieldIdFromIndex(i));
    // merge: legt das Feld beim ersten Tipp an (create), danach update – beides erlauben die Rules.
    setDoc(ref, { [teamKey(this.myTeam())]: increment(n) }, { merge: true })
      .catch((e) => {
        // z. B. Feld inzwischen gesperrt oder Runde vorbei: Firestore nimmt die lokale Änderung zurück.
        console.warn(`Tipp auf ${fieldIdFromIndex(i)} abgelehnt:`, (e as Error).message);
        this.myTapCount.update((c) => Math.max(0, c - n));
      })
      .finally(() => {
        this.flushing[i] = Math.max(0, this.flushing[i] - n);
        if (this.phase() !== 'lobby') this.rebuild();
      });
  }

  private tickClock(): void {
    const now = Date.now() + this.offset;
    this.now.set(now);
    if (now >= this.endsAt()) this.end('time');
  }

  private end(reason: EndReason): void {
    if (this.phase() !== 'playing') return;
    this.phase.set('ended');
    this.endReason.set(reason);
    clearInterval(this.clockTimer);
    clearTimeout(this.flushTimer);
    this.clockTimer = undefined;
    this.flushTimer = undefined;
    this.now.set(reason === 'time' ? this.endsAt() : Date.now() + this.offset);
    this.buffer.fill(0); // nicht gesendete Tipps verfallen
    this.rebuild();
    // Listener bleiben aktiv: späte, noch gültige Schreibvorgänge fließen in den Endstand ein.
  }

  private leave(): void {
    for (const u of this.unsubs) u();
    this.unsubs = [];
    clearInterval(this.clockTimer);
    clearTimeout(this.flushTimer);
    this.clockTimer = undefined;
    this.flushTimer = undefined;
    this.phase.set('lobby');
    this.syncError.set(null);
  }
}