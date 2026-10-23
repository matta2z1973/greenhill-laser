/**
 * Number scanning that copes with the compact forms Illustrator and SVGO emit, e.g.
 * ".5.075" (= 0.5, 0.075), "10-5" (= 10, -5) and "1e-3".
 */
export const NUMBER_RE = /[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g;

export function parseNumberList(s: string | null | undefined): number[] {
  if (!s) return [];
  return (s.match(NUMBER_RE) ?? []).map(Number);
}

/** Cursor over SVG path data. Arc flags are single characters ("a1 1 0 01 5 5"). */
export class PathScanner {
  private i = 0;
  constructor(private readonly s: string) {}

  private skipSeparators() {
    while (this.i < this.s.length && /[\s,]/.test(this.s[this.i])) this.i++;
  }

  atEnd(): boolean {
    this.skipSeparators();
    return this.i >= this.s.length;
  }

  /** Next command letter, or null if the next token is a number (implicit repeat). */
  peekCommand(): string | null {
    this.skipSeparators();
    const c = this.s[this.i];
    return c && /[MmZzLlHhVvCcSsQqTtAa]/.test(c) ? c : null;
  }

  takeCommand(): string {
    const c = this.peekCommand();
    if (!c) throw new Error(`Expected a path command at ${this.i}`);
    this.i++;
    return c;
  }

  hasNumber(): boolean {
    this.skipSeparators();
    return /[-+.\d]/.test(this.s[this.i] ?? "");
  }

  number(): number {
    this.skipSeparators();
    const re = /[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/y;
    re.lastIndex = this.i;
    const m = re.exec(this.s);
    if (!m) throw new Error(`Expected a number at ${this.i}`);
    this.i = re.lastIndex;
    return Number(m[0]);
  }

  flag(): boolean {
    this.skipSeparators();
    const c = this.s[this.i];
    if (c !== "0" && c !== "1") throw new Error(`Expected an arc flag at ${this.i}`);
    this.i++;
    return c === "1";
  }
}
