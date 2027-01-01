const collator = new Intl.Collator("en");

/** Names as people read them: D1 puts Ç, İ, Ö and Ş after Z. A tie keeps the order it came in. */
export const byName = (a: { name: string }, b: { name: string }): number =>
	collator.compare(a.name, b.name);
