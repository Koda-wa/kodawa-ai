import type { Tool } from './types';

/** Lets the model ask the user to choose, with a button per option, instead of writing the options out. */
export function askTools(): Tool[] {
  return [
    {
      name: 'ask_user',
      title: 'Ask you',
      description:
        'Ask the user to choose before you go on. They see your question with a button for each option and can also type their own answer. ' +
        'Use it whenever you would otherwise end a reply with options or a question they must answer: which approach, which file, yes or no, ' +
        'a missing fact. Keep the question short and give 2 to 6 options with short labels, the one you recommend first (with a one-line ' +
        'description each where it helps). Never list the options in your reply as well. Set multi when they may pick several.',
      inputSchema: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'The question, in one short sentence' },
          options: {
            type: 'array',
            description: '2 to 6 choices, the recommended one first',
            items: {
              type: 'object',
              properties: { label: { type: 'string', description: 'A few words' }, description: { type: 'string', description: 'What choosing it means, one line' } },
              required: ['label'],
              additionalProperties: false,
            },
          },
          multi: { type: 'boolean', description: 'The user may pick more than one' },
        },
        required: ['question', 'options'],
        additionalProperties: false,
      },
      summarize: (i) => `Asked: ${String(i.question).slice(0, 90)}`,
      run: async (i, ctx) => {
        if (!ctx.ask) return { text: 'Nobody can answer a question here. Decide yourself and say what you chose and why.', isError: true };
        const options = (Array.isArray(i.options) ? (i.options as Array<{ label?: unknown; description?: unknown }>) : [])
          .filter((o) => typeof o?.label === 'string' && o.label.trim())
          .slice(0, 6)
          .map((o) => ({ label: String(o.label).trim().slice(0, 80), ...(typeof o.description === 'string' && o.description.trim() ? { description: o.description.trim().slice(0, 200) } : {}) }));
        if (options.length < 2) return { text: 'Give at least two options, or ask in your reply if it is an open question.', isError: true };
        const answer = await ctx.ask({ question: String(i.question).trim().slice(0, 500), options, multi: i.multi === true });
        return { text: `The user answered: ${answer}`, detail: answer };
      },
    },
  ];
}
