/** Runs a renderer; a Radar answer with a shape it did not expect becomes one sentence, not a thrown tool error. */
export function render(fn: () => string): string {
  try {
    return fn();
  } catch (error) {
    return `Radar answered, but its answer could not be shown: ${error instanceof Error ? error.message : String(error)}`;
  }
}
