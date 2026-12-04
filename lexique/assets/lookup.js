/* Lexique — recherche d'un mot.
 *
 * Trois sources publiques, sans clé ni serveur, interrogées depuis le
 * navigateur (toutes acceptent les requêtes d'une autre origine) :
 *
 *  1. Le Wiktionnaire français : sa page d'un mot anglais ou espagnol donne
 *     des définitions *en français* — c'est la traduction, avec la nature du
 *     mot, des exemples traduits, et pour une forme fléchie (« hablaba »,
 *     « barked ») le lien vers le mot de base.
 *  2. Le Wiktionary anglais (mot anglais) ou le Wikcionario (mot espagnol) :
 *     la définition dans la langue du mot. Sert aussi à retrouver le mot de
 *     base quand le Wiktionnaire français n'a pas la forme fléchie.
 *  3. MyMemory : traduction automatique, en dernier recours seulement (mot
 *     absent des dictionnaires, ou expression de plusieurs mots).
 */
(function (global) {
  'use strict';

  var LANGS = {
    en: { name: 'Anglais', frSection: 'en', wikt: 'https://en.wiktionary.org' },
    es: { name: 'Espagnol', frSection: 'es', wikt: 'https://es.wiktionary.org' }
  };

  var FR = 'https://fr.wiktionary.org';

  function parseUrl(host, page) {
    return host + '/w/api.php?action=parse&format=json&formatversion=2&origin=*' +
      '&redirects=1&prop=text&disabletoc=1&disableeditsection=1&page=' + encodeURIComponent(page);
  }

  function fetchJson(url, signal) {
    return fetch(url, { signal: signal }).then(function (r) {
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  /* Page MediaWiki → document, ou null si la page n'existe pas. */
  function fetchPage(host, page, signal) {
    return fetchJson(parseUrl(host, page), signal).then(function (data) {
      if (!data || data.error || !data.parse) return null;
      var doc = new DOMParser().parseFromString(data.parse.text, 'text/html');
      var root = doc.querySelector('.mw-parser-output') || doc.body;
      root.querySelectorAll('style, script, sup.reference, .mw-editsection, .toc, .bandeau-voir, .noprint').forEach(function (n) { n.remove(); });
      return { title: data.parse.title, root: root };
    });
  }

  function clean(s) {
    return (s || '')
      .replace(/ /g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\s*\n\s*/g, ' ')
      .replace(/\s*\[(cita|citation|réf|ref)[^\]]{0,30}\]/gi, '')
      .replace(/\s+([,.;:!?)])/g, function (m, p) { return (p === ';' || p === ':' || p === '!' || p === '?') ? ' ' + p : p; })
      .trim();
  }

  /* Texte d'un nœud, sans les listes imbriquées (exemples, synonymes). */
  function ownText(node) {
    var c = node.cloneNode(true);
    c.querySelectorAll('ul, ol, dl, .sources').forEach(function (n) { n.remove(); });
    return clean(c.textContent);
  }

  /* « (Botanique) Écorce. » → { label: 'Botanique', text: 'Écorce' } */
  function splitLabel(text) {
    var label = '';
    var m;
    while ((m = text.match(/^\(([^()]{1,60})\)\s*/))) {
      label = label ? label + ', ' + m[1] : m[1];
      text = text.slice(m[0].length);
    }
    return { label: label, text: text.replace(/\s*\.$/, '') };
  }

  /* Suit la structure à plat des pages : les titres (div.mw-heading) puis
     leur contenu, en frères successifs. */
  function headingInfo(el) {
    if (!el.classList || !el.classList.contains('mw-heading')) return null;
    var h = el.querySelector('h2, h3, h4, h5');
    if (!h) return null;
    return { level: Number(h.tagName[1]), h: h, text: clean(h.textContent) };
  }

  var FORM_FR = /(pluriel|singulier|personne|participe|gérondif|prétérit|passé|féminin|masculin|comparatif|superlatif|impératif|subjonctif|indicatif|forme)\b[^]*\bd[e’']/i;
  var FORM_ES = /(persona|plural|femenino|masculino|participio|gerundio|forma|diminutivo|aumentativo|imperativo)\b[^]*\bde\b/i;

  /* ---------------------------------------------------------------- fr.wiktionary */

  /* Retourne { en: [...], es: [...] } : pour chaque langue présente, la liste
     des sections grammaticales { pos, defs: [{label, text, ex, exFr, lemma}] }. */
  function parseFrench(root, word) {
    var out = {};
    var lang = null, pos = null, inDefs = false;
    Array.prototype.forEach.call(root.children, function (el) {
      var hd = headingInfo(el);
      if (hd) {
        if (hd.level === 2) {
          var sec = hd.h.querySelector('.sectionlangue');
          lang = sec ? sec.id : null;
          if (lang && !LANGS[lang]) lang = null;
          pos = null;
        } else if (hd.level === 3 && lang) {
          var t = hd.h.querySelector('.titredef');
          if (t) {
            pos = { pos: clean(t.textContent).replace(/\s+\d+$/, ''), defs: [] };
            (out[lang] = out[lang] || []).push(pos);
            inDefs = true;
          } else { pos = null; }
        } else {
          inDefs = false; // h4 et plus : synonymes, dérivés, traductions…
        }
        return;
      }
      if (!pos || !inDefs || el.tagName !== 'OL') return;
      Array.prototype.forEach.call(el.children, function (li) {
        if (li.tagName !== 'LI') return;
        var raw = ownText(li);
        if (!raw) return;
        var d = splitLabel(raw);
        var ex = li.querySelector(':scope > ul > li .example');
        if (ex) {
          var q = ex.querySelector('q') || ex;
          d.ex = clean(q.textContent);
          var tr = ex.parentNode.querySelector('dl dd');
          if (tr) d.exFr = clean(tr.textContent).replace(/^traduction\s*:\s*/i, '');
        }
        if (FORM_FR.test(raw) || /^forme/i.test(pos.pos)) {
          var links = li.querySelectorAll(':scope > bdi[lang] a, :scope > i bdi[lang] a, :scope > a');
          var last = links[links.length - 1];
          if (last) {
            var lemma = (last.getAttribute('title') || last.textContent).trim();
            if (lemma && lemma.toLowerCase() !== word.toLowerCase()) d.lemma = lemma;
          }
        }
        pos.defs.push(d);
      });
    });
    Object.keys(out).forEach(function (k) {
      out[k] = out[k].filter(function (p) { return p.defs.length; });
      if (!out[k].length) delete out[k];
    });
    return out;
  }

  function lookupFrench(word, signal) {
    return fetchPage(FR, word, signal).then(function (page) {
      if (!page) return null;
      return { title: page.title, langs: parseFrench(page.root, word) };
    });
  }

  /* ---------------------------------------------------------------- source */

  function htmlText(html) {
    var doc = new DOMParser().parseFromString('<div>' + html + '</div>', 'text/html');
    return clean(doc.body.textContent);
  }

  /* Wiktionary anglais : l'API REST renvoie déjà les définitions par langue. */
  function lookupEnglish(word, signal) {
    var url = LANGS.en.wikt + '/api/rest_v1/page/definition/' + encodeURIComponent(word.replace(/ /g, '_'));
    return fetchJson(url, signal).then(function (data) {
      if (!data || !data.en) return null;
      var lemma = null;
      var sections = data.en.map(function (entry) {
        var defs = [];
        (entry.definitions || []).forEach(function (d) {
          if (!d.definition) return;
          var doc = new DOMParser().parseFromString('<div>' + d.definition + '</div>', 'text/html');
          var link = doc.querySelector('.form-of-definition-link a');
          var text = clean(doc.body.textContent);
          if (!text) return;
          var def = { text: text.replace(/\s*\.$/, '') };
          if (link) {
            def.lemma = (link.getAttribute('title') || link.textContent).trim();
            if (!lemma && def.lemma.toLowerCase() !== word.toLowerCase()) lemma = def.lemma;
          }
          if (d.examples && d.examples.length) def.ex = htmlText(d.examples[0]);
          defs.push(def);
        });
        return { pos: entry.partOfSpeech, defs: defs };
      }).filter(function (s) { return s.defs.length; });
      return sections.length ? { sections: sections, lemma: lemma } : null;
    });
  }

  var ES_SKIP = /^(etimolog|pronunciaci|traducci|véase|vease|información|informacion|referencias|locuciones|conjugaci|forma flexiva$)/i;

  /* Wikcionario : section « Español », définitions en <dl><dt>1</dt><dd>…</dd>. */
  function lookupSpanish(word, signal) {
    return fetchPage(LANGS.es.wikt, word, signal).then(function (page) {
      if (!page) return null;
      var sections = [], cur = null, inEs = false, lemma = null;
      Array.prototype.forEach.call(page.root.children, function (el) {
        var hd = headingInfo(el);
        if (hd) {
          if (hd.level === 2) { inEs = /^español/i.test(hd.text); cur = null; }
          else if (inEs && !ES_SKIP.test(hd.text) && !/^etimolog/i.test(hd.text)) {
            cur = { pos: hd.text.replace(/\s+\d+$/, ''), defs: [] };
            sections.push(cur);
          } else { cur = null; }
          return;
        }
        if (!inEs || !cur || el.tagName !== 'DL') return;
        var label = '';
        Array.prototype.forEach.call(el.children, function (n) {
          if (n.tagName === 'DT') { label = clean(n.textContent).replace(/^\d+\s*/, ''); return; }
          if (n.tagName !== 'DD') return;
          var text = ownText(n);
          if (!text) return;
          var def = { label: label, text: text.replace(/\s*\.$/, '') };
          if (FORM_ES.test(text)) {
            var links = n.querySelectorAll('a');
            var last = links[links.length - 1];
            if (last) {
              def.lemma = (last.getAttribute('title') || last.textContent).trim();
              if (!lemma && def.lemma.toLowerCase() !== word.toLowerCase()) lemma = def.lemma;
            }
          }
          cur.defs.push(def);
          label = '';
        });
      });
      sections = sections.filter(function (s) { return s.defs.length; });
      return sections.length ? { sections: sections, lemma: lemma } : null;
    });
  }

  /* ---------------------------------------------------------------- MyMemory */

  function machineTranslate(text, lang, signal) {
    var url = 'https://api.mymemory.translated.net/get?langpair=' + lang + '|fr&q=' + encodeURIComponent(text);
    return fetchJson(url, signal).then(function (data) {
      if (!data || data.responseStatus !== 200 || !data.responseData) return null;
      var t = clean(data.responseData.translatedText);
      if (!t || t.toLowerCase() === text.toLowerCase() || /MYMEMORY WARNING/i.test(t)) return null;
      return t;
    });
  }

  /* ---------------------------------------------------------------- assemblage */

  function settle(p) {
    return p.then(function (v) { return { ok: true, v: v }; }, function (e) {
      if (e && e.name === 'AbortError') throw e;
      return { ok: false, e: e };
    });
  }

  /* Au moins une définition propre (pas seulement « forme de … »). */
  function hasOwn(sections) {
    return sections.some(function (s) { return s.defs.some(function (d) { return !d.lemma; }); });
  }

  function firstLemma(sections) {
    for (var i = 0; i < sections.length; i++) {
      for (var j = 0; j < sections[i].defs.length; j++) {
        if (sections[i].defs[j].lemma) return sections[i].defs[j];
      }
    }
    return null;
  }

  /* Mots de base plausibles d'une forme anglaise que le Wiktionnaire n'a pas
     (« lumbering » → lumber, lumbere…). Trois essais au plus. */
  function englishStems(w) {
    var c = [];
    function add(x) { if (x && x.length > 2 && x !== w && c.indexOf(x) === -1) c.push(x); }
    var m;
    if ((m = w.match(/^(.+)ie[sd]$/))) add(m[1] + 'y');
    if ((m = w.match(/^(.+)ing$/))) { add(m[1]); add(m[1] + 'e'); if (/(.)\1$/.test(m[1])) add(m[1].slice(0, -1)); }
    if ((m = w.match(/^(.+)ed$/))) { add(m[1]); add(m[1] + 'e'); if (/(.)\1$/.test(m[1])) add(m[1].slice(0, -1)); }
    if ((m = w.match(/^(.+)es$/))) add(m[1]);
    if ((m = w.match(/^(.+[^s])s$/))) add(m[1]);
    if ((m = w.match(/^(.+)ly$/))) add(m[1]);
    if ((m = w.match(/^(.+)er$/))) add(m[1]);
    return c.slice(0, 3);
  }

  /* lookup('hablaba', 'es') → {
       query      : ce qui a été tapé,
       lang,
       word       : le mot à apprendre (le mot de base pour une forme fléchie),
       form       : { of, text, switched } — la forme fléchie et son mot de base,
       fr         : sections en français (traduction),
       src        : sections dans la langue du mot (définition),
       mt         : traduction automatique, si aucun dictionnaire n'a mieux,
       otherLang  : l'autre langue, si le mot n'existe que dans celle-là,
       offline    : aucune source n'a répondu }  */
  function lookup(query, lang, signal) {
    var q = query.trim().replace(/\s+/g, ' ');
    var lower = q.toLowerCase();
    var other = lang === 'en' ? 'es' : 'en';
    var srcFn = lang === 'en' ? lookupEnglish : lookupSpanish;
    var res = { query: q, lang: lang, word: lower, form: null, fr: [], src: [], mt: null, otherLang: null, offline: false };

    function frFor(word) {
      return settle(lookupFrench(word, signal)).then(function (r) {
        return r.ok && r.v ? r.v.langs[lang] || [] : [];
      });
    }
    function srcFor(word) {
      return settle(srcFn(word, signal)).then(function (r) { return r.ok && r.v ? r.v : null; });
    }

    /* Passe au mot de base, s'il a lui-même une traduction. */
    function switchTo(lemma, keepSrc) {
      return Promise.all([frFor(lemma), keepSrc ? null : srcFor(lemma)]).then(function (rs) {
        if (!hasOwn(rs[0])) return false;
        res.fr = rs[0];
        res.word = lemma;
        if (rs[1] && rs[1].sections.length) res.src = rs[1].sections;
        return true;
      });
    }

    return Promise.all([settle(lookupFrench(lower, signal)), settle(srcFn(lower, signal))]).then(function (rs) {
      var fr = rs[0], src = rs[1];
      if (!fr.ok && !src.ok) { res.offline = navigator.onLine === false ? 'network' : 'sources'; return res; }
      var frData = fr.ok && fr.v ? fr.v : null;
      var srcData = src.ok && src.v ? src.v : null;
      res.fr = frData && frData.langs[lang] || [];
      res.src = srcData ? srcData.sections : [];
      if (frData && !res.fr.length && frData.langs[other]) res.otherLang = other;
      if (frData && res.fr.length) res.word = frData.title;
      if (hasOwn(res.fr)) return res;

      // Le sens premier côté source dit si le mot vit d'abord par lui-même
      // (« hechizo », un nom) ou comme forme d'un autre (« barked »).
      var ownSrc = !!(res.src.length && res.src[0].defs.length && !res.src[0].defs[0].lemma);
      var formDef = firstLemma(res.fr) || (srcData && srcData.lemma ? firstLemma(res.src) : null);
      if (formDef) {
        // « hablaba » : simple forme de « hablar », on apprend « hablar ».
        // « hechizo » : forme de « hechizar » mais aussi un nom à part entière,
        // on garde « hechizo » et on propose d'aller voir « hechizar ».
        res.form = { of: formDef.lemma, text: formDef.text, switched: false };
        if (ownSrc) return res;
        return switchTo(formDef.lemma, false).then(function (ok) { res.form.switched = ok; return res; });
      }

      if (lang !== 'en' || res.fr.length) return res;
      // Forme anglaise absente du Wiktionnaire : on tente les bases probables.
      var stems = englishStems(lower);
      return stems.reduce(function (p, stem) {
        return p.then(function (found) {
          if (found) return found;
          return frFor(stem).then(function (secs) { return hasOwn(secs) ? { stem: stem, fr: secs } : null; });
        });
      }, Promise.resolve(null)).then(function (found) {
        if (!found) return res;
        res.form = { of: found.stem, text: 'Probablement une forme de ' + found.stem, switched: !ownSrc, guessed: true };
        if (ownSrc) return res;
        res.fr = found.fr;
        res.word = found.stem;
        return srcFor(found.stem).then(function (s) { if (s && s.sections.length) res.src = s.sections; return res; });
      });
    }).then(function (res2) {
      if (res2.offline || hasOwn(res2.fr)) return res2;
      return settle(machineTranslate(q, lang, signal)).then(function (m) {
        if (m.ok) res2.mt = m.v;
        return res2;
      });
    });
  }

  function pageUrl(word, lang) {
    return FR + '/wiki/' + encodeURIComponent(word.replace(/ /g, '_')) + '#' + LANGS[lang].frSection;
  }

  global.Lookup = { lookup: lookup, pageUrl: pageUrl, hasOwn: hasOwn, LANGS: LANGS };
})(window);
