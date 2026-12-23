/**
 * One place for "1 point" / "2 points". Every count the app prints next to
 * a noun goes through here, so "Up 1 points" cannot come back.
 */

/** "1 point", "2 points", "0 points". `many` defaults to `one` + "s". */
export function plural(n: number, one: string, many: string = `${one}s`): string {
  return `${n} ${Math.abs(n) === 1 ? one : many}`;
}

/** "1 point", "5 points". The sign is the caller's ("up", "down", "+"). */
export const points = (n: number) => plural(Math.abs(n), 'point');

/** The short form for pills: "1 pt", "5 pts". */
export const pts = (n: number) => plural(Math.abs(n), 'pt');
