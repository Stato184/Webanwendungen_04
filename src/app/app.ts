import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import {
  IonApp, IonButton, IonContent, IonInput, IonLabel, IonModal,
  IonSegment, IonSegmentButton, IonSpinner, IonText,
} from '@ionic/angular';
import { DEFAULT_ROOM } from './firebase/firebase.config';
import { GameApi } from './game/game-api';
import { LocalGameService } from './game/local-game.service';
import { OnlineGameService, RoomEndedError } from './game/online-game.service';
import {
  GRID_SIZE, MAX_NAME_LENGTH, TEAM_COLORS, TEAM_COUNT, TEAM_NAMES, TEAM_TEXT,
  fieldIdFromIndex, normalizeRoomCode, suggestNextCode, validateRoomCode,
} from './game/rules';

interface Cell {
  index: number;
  id: string;
  owner: number | null;
  lead: number;
  locked: boolean;
  mine: boolean;
  bg: string;
  fg: string;
}

interface RankRow {
  team: number;
  fields: number;
  pct: number; // Anteil an allen Feldern in Prozent
}

type Mode = 'online' | 'local';

const NEUTRAL_BG = '#2a2a38';
const NEUTRAL_FG = '#8a8aa0';

/** Firebase-Fehler in verständliche Meldungen übersetzen. */
function describeError(e: unknown): string {
  if (e instanceof RoomEndedError) {
    return 'Dieser Raum ist bereits beendet. Ich habe einen neuen Code vorgeschlagen.';
  }
  const code = (e as { code?: string }).code ?? '';
  switch (code) {
    case 'auth/admin-restricted-operation':
    case 'auth/operation-not-allowed':
      return 'Anonyme Anmeldung ist im Firebase-Projekt nicht aktiviert.';
    case 'permission-denied':
    case 'firestore/permission-denied':
      return 'Zugriff verweigert. Sind die Firestore-Regeln veröffentlicht, und stimmt die Uhrzeit des Geräts?';
    case 'unavailable':
    case 'auth/network-request-failed':
      return 'Keine Verbindung zu Firebase.';
    default:
      return (e as Error).message || 'Unbekannter Fehler.';
  }
}

function detailValue(e: Event): string {
  return String((e as CustomEvent<{ value?: string | number | null }>).detail?.value ?? '');
}

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    IonApp, IonButton, IonContent, IonInput, IonLabel, IonModal,
    IonSegment, IonSegmentButton, IonSpinner, IonText,
  ],
})
export class App {
  private readonly local = inject(LocalGameService);
  private readonly online = inject(OnlineGameService);

  /** Aktive Spiel-Engine (Online oder lokale Demo). */
  protected readonly game = signal<GameApi>(this.local);

  protected readonly teamIds = Array.from({ length: TEAM_COUNT }, (_, i) => i);
  protected readonly names = TEAM_NAMES;
  protected readonly colors = TEAM_COLORS;
  protected readonly texts = TEAM_TEXT;
  protected readonly maxName = MAX_NAME_LENGTH;
  protected readonly gridSize = GRID_SIZE;

  protected readonly mode = signal<Mode>('online');
  protected readonly nameInput = signal('');
  protected readonly roomInput = signal(DEFAULT_ROOM);
  protected readonly teamInput = signal(0);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly inLobby = computed(() => this.game().phase() === 'lobby');
  protected readonly ended = computed(() => this.game().phase() === 'ended');

  protected readonly roomLabel = computed(() =>
    this.mode() === 'online' ? this.online.roomCode() : 'Demo',
  );
  protected readonly syncError = computed(() =>
    this.mode() === 'online' ? this.online.syncError() : null,
  );

  /**
   * Farbe = immer das führende Team (volle Teamfarbe).
   * Kein Führender (Gleichstand oder noch keine Tipps) = neutral grau.
   * Die Zahl im Feld ist der Vorsprung vor dem Zweitbesten.
   */
  protected readonly cells = computed<Cell[]>(() => {
    const g = this.game();
    const states = g.states();
    const mine = g.myTaps();
    return states.map((st, index) => {
      const owner = st.owner;
      return {
        index,
        id: fieldIdFromIndex(index),
        owner,
        lead: st.lead,
        locked: st.locked,
        mine: mine.has(index),
        bg: owner === null ? NEUTRAL_BG : TEAM_COLORS[owner],
        fg: owner === null ? NEUTRAL_FG : TEAM_TEXT[owner],
      };
    });
  });

  protected readonly timeText = computed(() => {
    const s = Math.ceil(this.game().remainingMs() / 1000);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  });

  // ---------------------------------------------------------- Endbildschirm

  protected readonly resultText = computed(() => {
    const w = this.game().winnerTeams();
    if (w.length === 0) return 'Niemand hat Felder – Unentschieden!';
    if (w.length > 1) return `Unentschieden: ${w.map((t) => TEAM_NAMES[t]).join(' & ')}`;
    return `Team ${TEAM_NAMES[w[0]]} gewinnt!`;
  });

  /** Überschrift aus Sicht des eigenen Teams. */
  protected readonly headline = computed(() => {
    const g = this.game();
    const w = g.winnerTeams();
    if (w.length === 0 || w.length > 1) return w.includes(g.myTeam()) ? 'Unentschieden' : 'Spiel vorbei';
    return w[0] === g.myTeam() ? '🏆 Dein Team hat gewonnen!' : 'Dein Team hat verloren';
  });

  /** Banner in der Farbe des Siegerteams (bei Unentschieden neutral). */
  protected readonly winnerBg = computed(() => {
    const w = this.game().winnerTeams();
    return w.length === 1 ? TEAM_COLORS[w[0]] : NEUTRAL_BG;
  });
  protected readonly winnerFg = computed(() => {
    const w = this.game().winnerTeams();
    return w.length === 1 ? TEAM_TEXT[w[0]] : '#f2f2f7';
  });

  /** Teams nach Feldern sortiert, mit Anteil für den Balken. */
  protected readonly ranking = computed<RankRow[]>(() =>
    this.game()
      .scores()
      .map((fields, team) => ({ team, fields, pct: (fields / (GRID_SIZE * GRID_SIZE)) * 100 }))
      .sort((a, b) => b.fields - a.fields || a.team - b.team),
  );

  // ---------------------------------------------------------------- Aktionen

  protected async start(): Promise<void> {
    if (this.busy()) return;
    this.error.set(null);

    if (this.mode() === 'local') {
      this.game.set(this.local);
      this.local.start(this.nameInput(), this.teamInput());
      return;
    }

    const code = normalizeRoomCode(this.roomInput());
    this.roomInput.set(code);
    const invalid = validateRoomCode(code);
    if (invalid) {
      this.error.set(invalid);
      return;
    }

    this.busy.set(true);
    this.game.set(this.online);
    try {
      await this.online.join(code, this.nameInput(), this.teamInput());
    } catch (e) {
      if (e instanceof RoomEndedError) this.roomInput.set(suggestNextCode(code));
      this.error.set(describeError(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected onMode(event: Event): void {
    const v = detailValue(event);
    if (v === 'online' || v === 'local') this.mode.set(v);
  }

  protected onName(event: Event): void {
    this.nameInput.set(detailValue(event));
  }

  protected onRoom(event: Event): void {
    this.roomInput.set(detailValue(event));
  }

  /** pointerdown statt click: reagiert sofort, ohne Verzögerung. */
  protected tap(event: PointerEvent, cell: Cell): void {
    event.preventDefault();
    if (!this.game().tap(cell.index)) return;
    (event.currentTarget as HTMLElement).animate(
      [{ transform: 'scale(0.82)' }, { transform: 'scale(1.12)' }, { transform: 'scale(1)' }],
      { duration: 160, easing: 'ease-out' },
    );
  }
}