import type { Config } from './config.ts';

/**
 * Optional. Only used when a repository has no Dockerfile and no template fits.
 * Sends the names of the top-level files, not their contents.
 */
export async function askForDockerfile(model: NonNullable<Config['model']>, files: string[], port: number): Promise<string> {
  if (!model.name) throw new Error('AI_API_KEY is set, but AI_MODEL is not.');
  const response = await fetch(`${model.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${model.key}` },
    signal: AbortSignal.timeout(60_000),
    body: JSON.stringify({
      model: model.name,
      messages: [
        {
          role: 'system',
          content: 'Write one production Dockerfile. Pin base images by tag, use a small base, do not run as root. Answer with the Dockerfile only.',
        },
        { role: 'user', content: `The app listens on port ${port}. Top-level files:\n${files.slice(0, 200).join('\n')}` },
      ],
    }),
  });
  if (!response.ok) throw new Error(`The language model answered with status ${response.status}.`);
  const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
  const text = (body.choices?.[0]?.message?.content ?? '').replace(/^```[a-z]*\n?|```\s*$/gim, '').trim();
  if (!/^\s*(ARG|FROM)\s/im.test(text)) throw new Error('The language model did not return a Dockerfile.');
  return text;
}
