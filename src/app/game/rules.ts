/**
 * Reine Spielregeln und Datenmodell von Tap War.
 * Kein Angular, kein Firebase.
 */

export const GRID_SIZE = 12;
export const TEAM_COUNT = 4;
export const WIN_AT = 30;          // 30 Tipps => Feld endgültig gewonnen
export const MAX_BATCH = 10;       // max. increment(n) pro Schreibvorgang
export const ROUND_MS = 3 * 60 * 1000;
export const MAX_NAME_LENGTH = 16; // laut Firestore Rules

export const TEAM_NAMES = ['Rot', 'Blau', 'Grün', 'Gelb'] as const;
export const TEAM_COLORS = ['#e53935', '#1e88e5', '#43a047', '#fdd835'] as const;
export const TEAM_TEXT = ['#ffffff', '#ffffff', '#ffffff', '#222222'] as const;

/** rooms/{raumcode} */
export interface RoomDoc {
  createdAt: number; // ms (in Firestore: Timestamp)
  endsAt: number;    // createdAt + 3 Minuten
}

/** rooms/{raumcode}/players/{uid} */
export interface PlayerDoc {
  name: string;
  team: number;      // 0–3
  joinedAt: number;
}

/** rooms/{raumcode}/fields/{x_y} – fehlende Zähler gelten als 0 */
export interface FieldDoc {
  t0?: number;
  t1?: number;
  t2?: number;
  t3?: number;
}

export interface FieldState {
  counts: [number, number, number, number];
  owner: number | null; // null = niemand
  lead: number;         // Vorsprung des Besitzers vor dem Zweitbesten
  locked: boolean;      // endgültig gewonnen (>= 30)
}

export function fieldId(x: number, y: number): string {
  return `${x}_${y}`;
}

export function fieldIdFromIndex(i: number): string {
  return fieldId(i % GRID_SIZE, Math.floor(i / GRID_SIZE));
}

/** "x_y" -> Index (y * 12 + x), -1 bei ungültiger ID. */
export function indexFromFieldId(id: string): number {
  const m = /^(\d{1,2})_(\d{1,2})$/.exec(id);
  if (!m) return -1;
  const x = Number(m[1]);
  const y = Number(m[2]);
  if (x >= GRID_SIZE || y >= GRID_SIZE) return -1;
  return y * GRID_SIZE + x;
}

export function teamKey(team: number): 't0' | 't1' | 't2' | 't3' {
  return `t${team}` as 't0' | 't1' | 't2' | 't3';
}

export function counts(doc: FieldDoc | undefined): [number, number, number, number] {
  return [doc?.t0 ?? 0, doc?.t1 ?? 0, doc?.t2 ?? 0, doc?.t3 ?? 0];
}

/**
 * Besitz eines Feldes nach den Spielregeln.
 *
 * Normalfall: Team mit den meisten Tipps, bei Gleichstand niemand.
 * Ab 30 Tipps ist das Feld endgültig gewonnen. Erreichen (durch gleichzeitige
 * Schreibvorgänge) zwei Teams die 30, gewinnt der höhere Zähler; bei exakt
 * gleichem Zähler der zuletzt Führende (lastLeader), sonst niemand.
 */
export function evaluate(doc: FieldDoc | undefined, lastLeader: number | null = null): FieldState {
  const c = counts(doc);

  const won = c
    .map((n, t) => ({ n, t }))
    .filter((e) => e.n >= WIN_AT)
    .sort((a, b) => b.n - a.n);

  if (won.length > 0) {
    let owner: number | null = won[0].t;
    if (won.length > 1 && won[1].n === won[0].n) {
      const tied = won.filter((e) => e.n === won[0].n).map((e) => e.t);
      owner = lastLeader !== null && tied.includes(lastLeader) ? lastLeader : null;
    }
    const lead = owner === null
      ? 0
      : c[owner] - Math.max(...c.filter((_, t) => t !== owner));
    return { counts: c, owner, lead, locked: true };
  }

  const max = Math.max(...c);
  if (max === 0) return { counts: c, owner: null, lead: 0, locked: false };

  const leaders = c.map((n, t) => ({ n, t })).filter((e) => e.n === max);
  if (leaders.length > 1) return { counts: c, owner: null, lead: 0, locked: false };

  const second = Math.max(...c.filter((_, t) => t !== leaders[0].t));
  return { counts: c, owner: leaders[0].t, lead: max - second, locked: false };
}

/** Felder pro Team. */
export function scoreboard(states: FieldState[]): [number, number, number, number] {
  const s: [number, number, number, number] = [0, 0, 0, 0];
  for (const st of states) if (st.owner !== null) s[st.owner]++;
  return s;
}

/** Siegerteams (mehrere bei Gleichstand, leer wenn niemand Felder hat). */
export function winners(scores: readonly number[]): number[] {
  const max = Math.max(...scores);
  if (max === 0) return [];
  return scores.map((n, t) => ({ n, t })).filter((e) => e.n === max).map((e) => e.t);
}

// ------------------------------------------------------------------ Raumcode

export const ROOM_CODE_MIN = 3;
export const ROOM_CODE_MAX = 30;

/** Einheitliches Format: Kleinbuchstaben, a–z 0–9 _ -, Leerzeichen werden zu _. */
export function normalizeRoomCode(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, ROOM_CODE_MAX);
}

/** null = gültig, sonst eine Fehlermeldung. */
export function validateRoomCode(code: string): string | null {
  if (code.length < ROOM_CODE_MIN) {
    return `Der Raumcode braucht mindestens ${ROOM_CODE_MIN} Zeichen (a–z, 0–9, _ und -).`;
  }
  if (code.startsWith('__') || code.endsWith('__')) {
    return 'Der Raumcode darf nicht mit __ beginnen oder enden.';
  }
  return null;
}

/** room_x -> room_x_2 -> room_x_3 ... */
export function suggestNextCode(code: string): string {
  const m = /^(.*)_(\d+)$/.exec(code);
  return m ? `${m[1]}_${Number(m[2]) + 1}` : `${code}_2`;
}