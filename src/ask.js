import { WORLD_COLORS, WORLD_NAMES, askQuestion, verseRef, verseText } from './data.js';
import { clear, el, snippet } from './util.js';

const SUGGESTIONS = [
  'I’m finding it stressful studying for an exam',
  'I feel alone at college',
  'My parents and I keep arguing',
  'I made a mistake and feel guilty',
  'I lost my job and money is tight',
  'I can’t forgive a friend who betrayed me',
];
const WORLDS = ['ot', 'nt', 'q'];

// The Ask panel. It does not write text: it shows verses, chosen by the server from the question, with their references.
export function createAsk({ openVerse, lightUp }) {
  const messages = el('div', { class: 'ask-messages', 'aria-live': 'polite' });
  const input = el('textarea', { class: 'ask-input', rows: 2, placeholder: 'Ask in your own words, e.g. “I’m finding it stressful studying for an exam”', 'aria-label': 'Your question' });
  const send = el('button', { class: 'ask-send', type: 'submit' }, 'Ask');
  const close = el('button', { class: 'ask-close', type: 'button', 'aria-label': 'Close the Ask panel' }, '×');
  const form = el('form', { class: 'ask-form' }, input, send);
  const panel = el('aside', { id: 'ask', class: 'ask', hidden: true, 'aria-label': 'Ask' },
    el('header', { class: 'ask-head' },
      el('div', {}, el('h2', {}, 'Ask'),
        el('p', { class: 'muted' }, 'Plain-language questions, answered with verses from all three texts.')),
      close),
    el('p', { class: 'ask-note' },
      'No AI writes these answers. Your words are matched by meaning to a hand-made list of life themes, then to the closest verses of the Old Testament, New Testament and Qur’an. The verses are the answer; read them in context.'),
    messages, form);
  let busy = false;

  const welcome = () => {
    clear(messages);
    messages.append(
      el('div', { class: 'ask-bubble bot' }, el('p', {}, 'Tell me what is on your mind, in plain words. I will look through the Old Testament, the New Testament and the Qur’an and show you what each says, with references.')),
      el('div', { class: 'ask-suggestions' }, SUGGESTIONS.map((text) => el('button', { class: 'chip', type: 'button', onClick: () => ask(text) }, text))));
  };

  function verseCard(hit) {
    const id = hit.id;
    return el('article', { class: 'ask-verse', style: `--c:${WORLD_COLORS[hit.world]}` },
      el('header', {},
        el('button', { class: 'ref', type: 'button', onClick: () => openVerse(id) }, verseRef(id)),
        el('span', { class: 'badge' }, hit.pinned ? 'hand-picked' : `closest by meaning · ${hit.score.toFixed(2)}`)),
      el('p', {}, snippet(verseText(id), 280)));
  }

  function worldBlock(world, hits) {
    if (!hits.length) {
      return el('div', { class: 'ask-world', style: `--c:${WORLD_COLORS[world]}` },
        el('h4', {}, WORLD_NAMES[world]), el('p', { class: 'muted' }, 'Nothing close enough.'));
    }
    const shown = hits.slice(0, 2).map((hit) => verseCard({ ...hit, world }));
    const hidden = hits.slice(2).map((hit) => verseCard({ ...hit, world }));
    const more = hidden.length ? el('button', { class: 'more', type: 'button', onClick: () => {
      more.replaceWith(...hidden);
    } }, `Show ${hidden.length} more`) : null;
    return el('div', { class: 'ask-world', style: `--c:${WORLD_COLORS[world]}` }, el('h4', {}, WORLD_NAMES[world]), ...shown, more);
  }

  function answerBubble(result) {
    const bubble = el('div', { class: 'ask-bubble bot' });
    const labels = result.themes.map((theme) => theme.label);
    if (result.safety) {
      bubble.append(el('p', { class: 'notice' },
        'If you are thinking about harming yourself, please contact your local emergency number or a crisis line now, or tell someone you trust. This tool only finds verses; it cannot help in a crisis.'));
    }
    if (labels.length) {
      bubble.append(el('p', {}, 'I read this as ', el('b', {}, labels.join(' and ')), '. Here is what each text says. The verses are the answer; I have added no advice.'));
    } else {
      bubble.append(el('p', {}, 'I do not have a hand-made theme for that, so these are the closest verses by meaning. Treat them as leads, not as an answer.'));
    }
    const ids = [];
    const cite = [];
    const groups = result.themes.length ? result.themes : [{ label: 'Closest by meaning', summary: '', verses: result.fallback }];
    for (const group of groups) {
      bubble.append(el('h3', { class: 'ask-theme' }, group.label), group.summary ? el('p', { class: 'muted' }, group.summary) : null);
      for (const world of WORLDS) {
        const hits = group.verses?.[world] ?? [];
        hits.forEach((hit) => { ids.push({ id: hit.id, score: hit.score }); cite.push(verseRef(hit.id)); });
        bubble.append(worldBlock(world, hits));
      }
    }
    if (ids.length) {
      bubble.append(el('div', { class: 'ask-actions' },
        el('button', { class: 'chip light', type: 'button', onClick: () => lightUp(ids, result.question) }, 'Light these up in the 3D universe'),
        el('button', { class: 'chip', type: 'button', onClick: (event) => {
          navigator.clipboard?.writeText(`${result.question}\n${[...new Set(cite)].join('; ')}`);
          event.target.textContent = 'Copied';
        } }, 'Copy the references')));
    }
    bubble.append(el('p', { class: 'ask-foot muted' }, `Old and New Testament: King James Version. Qur’an: Pickthall. Found in ${result.ms} ms.`));
    return bubble;
  }

  async function ask(question) {
    const text = question.trim();
    if (!text || busy) return;
    busy = true;
    input.value = '';
    messages.querySelector('.ask-suggestions')?.remove();
    messages.append(el('div', { class: 'ask-bubble me' }, text));
    const waiting = el('div', { class: 'ask-bubble bot muted' }, 'Looking through the three texts…');
    messages.append(waiting);
    messages.scrollTop = messages.scrollHeight;
    try {
      const result = await askQuestion(text);
      waiting.replaceWith(answerBubble(result));
    } catch (error) {
      waiting.replaceWith(el('div', { class: 'ask-bubble bot' }, el('p', { class: 'notice' },
        import.meta.env.DEV ? 'Ask is unavailable. Check the local search server or run npm run search.'
          : 'Ask is temporarily unavailable. Try again in a moment.')));
    }
    busy = false;
    messages.scrollTop = messages.scrollHeight;
  }

  form.addEventListener('submit', (event) => { event.preventDefault(); ask(input.value); });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); ask(input.value); }
  });
  welcome();

  const show = () => { panel.hidden = false; document.body.classList.add('ask-open'); input.focus(); };
  const hide = () => { panel.hidden = true; document.body.classList.remove('ask-open'); };
  close.addEventListener('click', hide);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !panel.hidden) hide(); });
  return { element: panel, show, hide, toggle: () => (panel.hidden ? show() : hide()) };
}
