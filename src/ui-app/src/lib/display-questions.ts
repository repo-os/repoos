/** Expand escaped separators left by older CLI invocations without splitting real line breaks. */
export function displayQuestions(questions: readonly string[]): string[] {
  return questions.flatMap((question) =>
    question
      .split(/\\n/)
      .map((part) => part.trim())
      .filter(Boolean),
  );
}
