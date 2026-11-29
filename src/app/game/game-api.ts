import type { Signal } from '@angular/core';
import type { FieldState } from './rules';
// Die Typen liegen (aus Schritt 1) im lokalen Service und werden hier nur durchgereicht.
import type { EndReason, Phase } from './local-game.service';

export type { EndReason, Phase };

/**
 * Gemeinsame Schnittstelle von Offline-Demo (LocalGameService) und
 * Online-Spiel (OnlineGameService). Die Oberfläche kennt nur diese Schnittstelle.
 */
export interface GameApi {
  readonly phase: Signal<Phase>;
  readonly endReason: Signal<EndReason>;
  readonly myTeam: Signal<number>;
  readonly remainingMs: Signal<number>;
  readonly states: Signal<FieldState[]>;
  readonly scores: Signal<readonly number[]>;
  readonly winnerTeams: Signal<number[]>;
  readonly playersPerTeam: Signal<number[]>;
  readonly myTaps: Signal<ReadonlySet<number>>;
  readonly myTapCount: Signal<number>;
  /** Tipp des Spielers. true, wenn er gezählt wurde. */
  tap(index: number): boolean;
  /** Zurück in die Lobby. */
  reset(): void;
}