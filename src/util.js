export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'style') node.setAttribute('style', value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function clear(node) {
  node.replaceChildren();
  return node;
}

// Returns text with every occurrence of `quote` wrapped in <mark>. Safe: built from text nodes only.
export function highlight(text, quote) {
  const fragment = document.createDocumentFragment();
  const index = quote ? text.indexOf(quote) : -1;
  if (index < 0) {
    fragment.append(text);
    return fragment;
  }
  fragment.append(text.slice(0, index), el('mark', {}, quote), text.slice(index + quote.length));
  return fragment;
}

export function highlightTerms(text, terms) {
  const fragment = document.createDocumentFragment();
  const usable = terms.filter((term) => term.length > 1);
  if (!usable.length) {
    fragment.append(text);
    return fragment;
  }
  const pattern = new RegExp(`(${usable.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'ig');
  text.split(pattern).forEach((part, index) => fragment.append(index % 2 ? el('mark', {}, part) : part));
  return fragment;
}

export function snippet(text, length = 190) {
  return text.length > length ? `${text.slice(0, length).replace(/\s+\S*$/, '')}…` : text;
}

export function debounce(callback, wait = 120) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => callback(...args), wait);
  };
}
