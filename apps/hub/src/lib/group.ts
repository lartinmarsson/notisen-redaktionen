/** The owner's group from a request: undefined = unchanged, "" or null = none (already trimmed by the schema). */
export function groupOf(input: string | null | undefined): string | null | undefined {
  if (input === undefined) return undefined;
  return input?.trim() || null;
}
