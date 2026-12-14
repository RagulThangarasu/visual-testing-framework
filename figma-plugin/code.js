// Visual Compare Export: saves the selected frames (layers, styles, text, component
// states, pictures and image files) into one JSON file. It runs inside Figma and sends nothing
// anywhere. Plain, older JavaScript on purpose: it runs in Figma's own sandbox.

figma.showUI(__html__, { width: 340, height: 360 });

function selectedFrames() {
  return figma.currentPage.selection.filter(function (node) {
    return ['FRAME', 'COMPONENT', 'INSTANCE', 'GROUP', 'SECTION'].indexOf(node.type) !== -1;
  });
}

function reportSelection() {
  figma.ui.postMessage({
    type: 'selection',
    frames: selectedFrames().map(function (node) {
      return { name: node.name, width: Math.round(node.width), height: Math.round(node.height) };
    }),
  });
}

// Records which image files each layer uses.
function collectImages(node, nodeImages) {
  if (node.visible === false) return;
  if ('fills' in node && Array.isArray(node.fills)) {
    const hashes = node.fills
      .filter(function (paint) {
        return paint.type === 'IMAGE' && paint.visible !== false && paint.imageHash;
      })
      .map(function (paint) {
        return paint.imageHash;
      });
    if (hashes.length) nodeImages[node.id] = hashes;
  }
  if ('children' in node) {
    node.children.forEach(function (child) {
      collectImages(child, nodeImages);
    });
  }
}

var MAX_SETS = 50;

// The component sets of the instances in a frame: they hold the hover and pressed designs.
async function componentStates(node, warnings) {
  const instances = node.findAllWithCriteria ? node.findAllWithCriteria({ types: ['INSTANCE'] }) : [];
  if (node.type === 'INSTANCE') instances.push(node);
  const sets = {};
  let missing = 0;
  for (let i = 0; i < instances.length && Object.keys(sets).length < MAX_SETS; i++) {
    try {
      const main = await instances[i].getMainComponentAsync();
      if (!main) continue;
      const set = main.parent && main.parent.type === 'COMPONENT_SET' ? main.parent : null;
      if (set) sets[set.id] = set;
      else if (main.remote) missing++;
    } catch (error) {
      missing++;
    }
  }
  const documents = [];
  const ids = Object.keys(sets);
  for (let i = 0; i < ids.length; i++) {
    try {
      // The set may be on a page that is not loaded yet.
      let page = sets[ids[i]];
      while (page.parent && page.type !== 'PAGE') page = page.parent;
      if (page.loadAsync) await page.loadAsync();
      const rest = await sets[ids[i]].exportAsync({ format: 'JSON_REST_V1' });
      const entry = rest.nodes && rest.nodes[ids[i]] ? rest.nodes[ids[i]] : rest;
      if (entry.document) documents.push(entry.document);
    } catch (error) {
      missing++;
    }
  }
  if (missing) {
    warnings.push(missing + ' component(s) in "' + node.name + '" could not give their other states. For library components, also export the library\'s component page');
  }
  return documents;
}

// Makes sure every text that uses a text style says which, by name.
async function textStyles(node, document, styles) {
  if (!node.findAllWithCriteria || !figma.getStyleByIdAsync) return;
  const layers = {};
  (function index(layer) {
    layers[layer.id] = layer;
    (layer.children || []).forEach(index);
  })(document);
  const texts = node.findAllWithCriteria({ types: ['TEXT'] });
  for (let i = 0; i < texts.length; i++) {
    const id = texts[i].textStyleId;
    const layer = layers[texts[i].id];
    // A text with several styles has no single one to name.
    if (typeof id !== 'string' || !id || !layer) continue;
    const known = layer.styles && (layer.styles.text || layer.styles.texts);
    if (known && styles[known]) continue;
    const style = await figma.getStyleByIdAsync(id);
    if (!style) continue;
    layer.styles = Object.assign({}, layer.styles, { text: id });
    styles[id] = { name: style.name, styleType: 'TEXT' };
  }
}

async function exportFrame(node, warnings) {
  const png = await node.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: 1 }, useAbsoluteBounds: true });
  const rest = await node.exportAsync({ format: 'JSON_REST_V1' });
  const entry = rest.nodes && rest.nodes[node.id] ? rest.nodes[node.id] : rest;
  if (!entry.document) throw new Error('Figma returned no layer data for "' + node.name + '"');

  const nodeImages = {};
  collectImages(node, nodeImages);
  const images = {};
  const ids = Object.keys(nodeImages);
  for (let i = 0; i < ids.length; i++) {
    for (let j = 0; j < nodeImages[ids[i]].length; j++) {
      const hash = nodeImages[ids[i]][j];
      if (images[hash]) continue;
      try {
        const image = figma.getImageByHash(hash);
        images[hash] = figma.base64Encode(await image.getBytesAsync());
      } catch (error) {
        warnings.push('An image in "' + node.name + '" could not be exported');
      }
    }
  }
  const styles = Object.assign({}, entry.styles);
  await textStyles(node, entry.document, styles);
  const variants = await componentStates(node, warnings);
  return {
    id: node.id,
    name: node.name,
    png: figma.base64Encode(png),
    document: entry.document,
    styles: styles,
    variants: variants.length ? variants : undefined,
    images: images,
    nodeImages: nodeImages,
  };
}

var FRAME_TYPES = ['FRAME', 'COMPONENT', 'INSTANCE', 'SECTION'];
var PER_FILE = 25;

// The top-level frames of a page, the way the API export finds them; says what it leaves out.
function pageFrames(container, found, left) {
  container.children.forEach(function (child) {
    if (child.visible === false) {
      left.hidden++;
    } else if (child.type === 'SECTION') {
      pageFrames(child, found, left);
    } else if (child.type === 'COMPONENT_SET') {
      child.children.forEach(function (variant) {
        if (variant.visible !== false) found.push({ node: variant, name: [child.name].concat(variant.name.split(',').map(function (p) { return p.split('=').pop().trim(); })).join('/') });
      });
    } else if (FRAME_TYPES.indexOf(child.type) !== -1) {
      found.push({ node: child, name: child.name });
    } else {
      left.other[child.type] = (left.other[child.type] || 0) + 1;
    }
  });
}

// Every named style and component of the file.
async function fileLibrary() {
  const library = { styles: {}, components: {}, componentSets: {} };
  const lists = [
    ['FILL', figma.getLocalPaintStylesAsync], ['TEXT', figma.getLocalTextStylesAsync],
    ['EFFECT', figma.getLocalEffectStylesAsync], ['GRID', figma.getLocalGridStylesAsync],
  ];
  for (let i = 0; i < lists.length; i++) {
    try {
      const styles = await lists[i][1].call(figma);
      styles.forEach(function (s) { library.styles[s.id] = { key: s.key, name: s.name, styleType: lists[i][0], description: s.description }; });
    } catch (error) {
      // a kind of style this Figma cannot list
    }
  }
  figma.root.children.forEach(function (page) {
    if (!page.findAllWithCriteria) return;
    page.findAllWithCriteria({ types: ['COMPONENT', 'COMPONENT_SET'] }).forEach(function (c) {
      const into = c.type === 'COMPONENT_SET' ? library.componentSets : library.components;
      into[c.id] = { key: c.key, name: c.name, description: c.description };
    });
  });
  return library;
}

// The whole file, one export file for every page (large pages are split), so nothing is missed.
async function exportAll() {
  const warnings = [];
  const pages = figma.root.children;
  const coverage = { pages: [] };
  let library;
  for (let p = 0; p < pages.length; p++) {
    const page = pages[p];
    figma.ui.postMessage({ type: 'progress', message: 'Page ' + (p + 1) + ' of ' + pages.length + ': ' + page.name });
    await page.loadAsync();
    const found = [];
    const left = { hidden: 0, other: {} };
    pageFrames(page, found, left);
    coverage.pages.push({ name: page.name, frames: found.length, hidden: left.hidden, other: left.other });
    if (p === 0) library = await fileLibrary();
    for (let start = 0; start < found.length; start += PER_FILE) {
      const frames = [];
      const chunk = found.slice(start, start + PER_FILE);
      for (let i = 0; i < chunk.length; i++) {
        figma.ui.postMessage({ type: 'progress', message: page.name + ': frame ' + (start + i + 1) + ' of ' + found.length });
        try {
          const frame = await exportFrame(chunk[i].node, warnings);
          frame.name = chunk[i].name;
          frame.page = page.name;
          frames.push(frame);
        } catch (error) {
          warnings.push('"' + chunk[i].name + '" on page "' + page.name + '" could not be exported: ' + (error && error.message ? error.message : error));
        }
      }
      if (!frames.length) continue;
      const part = found.length > PER_FILE ? '-' + (Math.floor(start / PER_FILE) + 1) : '';
      figma.ui.postMessage({
        type: 'file', more: true,
        name: (p + 1) + '-' + (page.name.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'page') + part + '.figma-export.json',
        content: JSON.stringify({
          format: 'visual-compare/baseline', version: 1, source: 'plugin', exportedAt: new Date().toISOString(),
          fileName: figma.root.name, warnings: warnings.splice(0), library: library, coverage: { pages: [coverage.pages[p]] }, frames: frames,
        }),
      });
    }
  }
  figma.ui.postMessage({ type: 'done', message: 'Done: ' + pages.length + ' page(s). Download every file below and add them all in Visual Compare.' });
}

// Every component of the file, one frame for each state, in files named after the component's group.
async function exportComponents() {
  const warnings = [];
  const pages = figma.root.children;
  const library = await fileLibrary();
  const found = [];
  for (let p = 0; p < pages.length; p++) {
    figma.ui.postMessage({ type: 'progress', message: 'Looking for components on ' + pages[p].name });
    await pages[p].loadAsync();
    pages[p].findAllWithCriteria({ types: ['COMPONENT_SET', 'COMPONENT'] }).forEach(function (c) {
      if (c.visible === false) return;
      if (c.type === 'COMPONENT_SET') {
        c.children.forEach(function (v) {
          if (v.visible !== false) found.push({ node: v, name: [c.name].concat(v.name.split(',').map(function (x) { return x.split('=').pop().trim(); })).join('/') });
        });
      } else if (!c.parent || c.parent.type !== 'COMPONENT_SET') {
        found.push({ node: c, name: c.name });
      }
    });
  }
  if (!found.length) throw new Error('This file has no components');
  const groups = {};
  found.forEach(function (f) {
    const group = f.name.split('/')[0];
    (groups[group] = groups[group] || []).push(f);
  });
  const names = Object.keys(groups);
  let done = 0;
  for (let g = 0; g < names.length; g++) {
    const list = groups[names[g]];
    for (let start = 0; start < list.length; start += PER_FILE) {
      const frames = [];
      for (let i = start; i < Math.min(list.length, start + PER_FILE); i++) {
        figma.ui.postMessage({ type: 'progress', message: 'Component ' + (++done) + ' of ' + found.length + ': ' + list[i].name });
        try {
          const frame = await exportFrame(list[i].node, warnings);
          frame.name = list[i].name;
          frame.page = 'Components';
          frames.push(frame);
        } catch (error) {
          warnings.push('"' + list[i].name + '" could not be exported: ' + (error && error.message ? error.message : error));
        }
      }
      if (!frames.length) continue;
      figma.ui.postMessage({
        type: 'file', more: true,
        name: 'components-' + (names[g].replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'group') + (list.length > PER_FILE ? '-' + (Math.floor(start / PER_FILE) + 1) : '') + '.figma-export.json',
        content: JSON.stringify({
          format: 'visual-compare/baseline', version: 1, source: 'plugin', exportedAt: new Date().toISOString(),
          fileName: figma.root.name, warnings: warnings.splice(0), library: library, frames: frames,
        }),
      });
    }
  }
  figma.ui.postMessage({ type: 'done', message: 'Done: ' + found.length + ' component state(s) in ' + names.length + ' group(s). Download every file below and add them all in Visual Compare.' });
}

figma.ui.onmessage = async function (message) {
  if (message.type === 'exportComponents') {
    try {
      await exportComponents();
    } catch (error) {
      figma.ui.postMessage({ type: 'error', message: String(error && error.message ? error.message : error) });
    }
    return;
  }
  if (message.type === 'exportAll') {
    try {
      await exportAll();
    } catch (error) {
      figma.ui.postMessage({ type: 'error', message: String(error && error.message ? error.message : error) });
    }
    return;
  }
  if (message.type !== 'export') return;
  const nodes = selectedFrames();
  if (!nodes.length) {
    figma.ui.postMessage({ type: 'error', message: 'Select at least one frame first.' });
    return;
  }
  try {
    const frames = [];
    const warnings = [];
    for (let i = 0; i < nodes.length; i++) {
      figma.ui.postMessage({ type: 'progress', message: 'Exporting ' + (i + 1) + ' of ' + nodes.length + ': ' + nodes[i].name });
      frames.push(await exportFrame(nodes[i], warnings));
    }
    const safe = nodes[0].name.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'frame';
    figma.ui.postMessage({
      type: 'file',
      name: safe + '.figma-export.json',
      content: JSON.stringify({
        format: 'visual-compare/baseline',
        version: 1,
        source: 'plugin',
        exportedAt: new Date().toISOString(),
        fileName: figma.root.name,
        warnings: warnings,
        frames: frames,
      }),
    });
  } catch (error) {
    figma.ui.postMessage({ type: 'error', message: String(error && error.message ? error.message : error) });
  }
};

figma.on('selectionchange', reportSelection);
reportSelection();
