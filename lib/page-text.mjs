// Page-text caps for an agent read (lever T17).
// T17's default page-text cap for a read when its verdict recorded no tested value.
export const READ_CAP_CHARS = 6000;
// The page text T17 hands an agent: at most cap characters (READ_CAP_CHARS when its verdict recorded none).
export const cappedText = (body, cap) => String(body ?? '').slice(0, Number(cap) || READ_CAP_CHARS);
