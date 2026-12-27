// A line for the terminal in pieces (spec 243): each is plain text or has a role of the theme. Who makes a line knows which of its words are a state and which
// come from outside; read back from the finished line, a name could pass for a state. Nothing here is made safe to print: who paints the pieces does that.
export type Role = "heading" | "code" | "dim" | "step" | "warning" | "error";
export type Piece = string | readonly [role: Role, text: string];
export type Line = readonly Piece[];

/** The line without its roles. */
export const words = (l: Line): string => l.map(p => typeof p === "string" ? p : p[1]).join("");
/** Names one after the other, each in the role. */
export const list = (names: readonly string[], role: Role = "code"): Piece[] => names.flatMap((n, i): Piece[] => [...i === 0 ? [] : [", "], [role, n]]);
/** A count in its role; one of nothing is only a note. */
export const counted = (n: number, role: Role, text = String(n)): Piece => [n > 0 ? role : "dim", text];
