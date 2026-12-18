(() => {
  'use strict';

  const DAY_MS = 86400000;
  const MIN_MS = 60000;
  const LEARN_AHEAD_MS = 20 * MIN_MS;

  /* =======================================================
     MODULE 1: UTILITIES & SANITIZATION
     ======================================================= */
  const Utils = {
    uid(prefix = 'id') {
      if (crypto && crypto.randomUUID) return `${prefix}_${crypto.randomUUID()}`;
      return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    },

    escapeHtml(str = '') {
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    },

    /** Strips scripts, iframes, event handlers, and javascript: URLs */
    sanitizeHtml(html = '') {
      const parser = new DOMParser();
      const doc = parser.parseFromString(String(html), 'text/html');
      doc.querySelectorAll('script, iframe, object, embed, style, link, meta').forEach(el => el.remove());
      doc.body.querySelectorAll('*').forEach(el => {
        for (const attr of [...el.attributes]) {
          const name = attr.name.toLowerCase();
          const val = attr.value.trim().toLowerCase();
          if (name.startsWith('on')) {
            el.removeAttribute(attr.name);
          } else if ((name === 'href' || name === 'src') && val.startsWith('javascript:')) {
            el.removeAttribute(attr.name);
          }
        }
      });
      return doc.body.innerHTML;
    },

    stripHtml(html = '') {
      const div = document.createElement('div');
      div.innerHTML = html;
      return (div.textContent || div.innerText || '').trim();
    },

    startOfToday(ts = Date.now()) {
      const d = new Date(ts);
      d.setHours(0, 0, 0, 0);
      return d.getTime();
    },

    dateKey(ts = Date.now()) {
      const d = new Date(ts);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    },

    formatInterval(minutes) {
      if (minutes < 1) return '<1m';
      if (minutes < 60) return `${Math.round(minutes)}m`;
      const hours = minutes / 60;
      if (hours < 24) return `${Math.round(hours)}h`;
      const days = minutes / 1440;
      if (days < 30) return `${Math.round(days)}d`;
      if (days < 365) return `${(days / 30).toFixed(1).replace(/\.0$/, '')}mo`;
      return `${(days / 365).toFixed(1).replace(/\.0$/, '')}y`;
    },

    formatDue(ts, state) {
      if (state === 'new') return 'New';
      const diff = ts - Date.now();
      if (diff <= 0) return 'Now';
      return `in ${Utils.formatInterval(diff / MIN_MS)}`;
    },

    parseTags(str = '') {
      return [...new Set(
        String(str)
          .split(/[,\s]+/)
          .map(t => t.trim().toLowerCase())
          .filter(Boolean)
      )];
    },

    parseSteps(stepsStr = '1 10') {
      const nums = String(stepsStr)
        .split(/[\s,;]+/)
        .map(v => parseFloat(v))
        .filter(n => Number.isFinite(n) && n > 0);
      return nums.length ? nums : [1, 10];
    },

    getClozeNumbers(text = '') {
      const re = /\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;
      const set = new Set();
      let m;
      while ((m = re.exec(text)) !== null) {
        set.add(parseInt(m[1], 10));
      }
      return [...set].sort((a, b) => a - b);
    },

    renderCloze(html = '', targetOrd = 1, reveal = false) {
      const re = /\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;
      return html.replace(re, (_, numStr, answer, hint) => {
        const num = parseInt(numStr, 10);
        if (num !== targetOrd) return answer;
        if (reveal) return `<span class="cloze-answer">${answer}</span>`;
        return `<span class="cloze-blank">[${hint ? hint : '...'}]</span>`;
      });
    },

    downloadFile(content, filename, mime = 'application/json') {
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },

    parseCSVLine(line, delimiter = ',') {
      const res = [];
      let cur = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (ch === delimiter && !inQuotes) {
          res.push(cur);
          cur = '';
        } else {
          cur += ch;
        }
      }
      res.push(cur);
      return res;
    },

    toCSVCell(val = '') {
      const s = String(val).replace(/\r?\n/g, ' ');
      if (/[",;\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
      return s;
    }
  };

  /* =======================================================
     MODULE 2: INDEXEDDB STORAGE
     ======================================================= */
  const DB = {
    name: 'FlashCardsAnkiDB',
    version: 1,
    db: null,

    async open() {
      if (this.db) return this.db;
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(this.name, this.version);
        req.onupgradeneeded = e => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains('decks')) {
            db.createObjectStore('decks', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('notes')) {
            db.createObjectStore('notes', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('cards')) {
            const cards = db.createObjectStore('cards', { keyPath: 'id' });
            cards.createIndex('noteId', 'noteId', { unique: false });
            cards.createIndex('deckId', 'deckId', { unique: false });
            cards.createIndex('due', 'due', { unique: false });
          }
          if (!db.objectStoreNames.contains('reviews')) {
            const rev = db.createObjectStore('reviews', { keyPath: 'id' });
            rev.createIndex('timestamp', 'timestamp', { unique: false });
          }
          if (!db.objectStoreNames.contains('meta')) {
            db.createObjectStore('meta', { keyPath: 'key' });
          }
        };
        req.onsuccess = () => {
          this.db = req.result;
          resolve(this.db);
        };
        req.onerror = () => reject(req.error);
      });
    },

    async getAll(storeName) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    },

    async put(storeName, value) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(value);
        tx.oncomplete = () => resolve(value);
        tx.onerror = () => reject(tx.error);
      });
    },

    async putMany(storeName, items) {
      if (!items.length) return;
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        items.forEach(item => store.put(item));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },

    async remove(storeName, key) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },

    async clear(storeName) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },

    async getMeta(key, fallback = null) {
      const db = await this.open();
      return new Promise(resolve => {
        const tx = db.transaction('meta', 'readonly');
        const req = tx.objectStore('meta').get(key);
        req.onsuccess = () => resolve(req.result ? req.result.value : fallback);
        req.onerror = () => resolve(fallback);
      });
    },

    async setMeta(key, value) {
      return this.put('meta', { key, value });
    }
  };

  /* =======================================================
     MODULE 3: SM-2 SCHEDULER (ANKI-STYLE)
     ======================================================= */
  const SM2 = {
    defaultSettings() {
      return {
        newPerDay: 20,
        maxReviews: 200,
        steps: '1 10',
        easeFactor: 2.5, // 250%
        graduatingInterval: 1, // days
        easyInterval: 4 // days
      };
    },

    /**
     * Computes next card state for rating (1..4):
     * 1 = Again, 2 = Hard, 3 = Good, 4 = Easy
     */
    schedule(card, settings, rating, now = Date.now()) {
      const s = { ...this.defaultSettings(), ...(settings || {}) };
      const steps = Utils.parseSteps(s.steps);
      const next = { ...card };
      let intervalMinutes = 1;

      const state = card.state || 'new';
      const ease = card.ease || s.easeFactor || 2.5;
      const intervalDays = card.interval || 0;
      const step = card.step || 0;

      if (state === 'new' || state === 'learning') {
        if (rating === 1) {
          next.state = 'learning';
          next.step = 0;
          intervalMinutes = steps[0];
          next.due = now + intervalMinutes * MIN_MS;
        } else if (rating === 2) {
          next.state = 'learning';
          next.step = step;
          const cur = steps[Math.min(step, steps.length - 1)];
          const nxt = step + 1 < steps.length ? steps[step + 1] : cur * 2;
          intervalMinutes = Math.round((cur + nxt) / 2);
          next.due = now + intervalMinutes * MIN_MS;
        } else if (rating === 3) {
          if (step + 1 < steps.length) {
            next.state = 'learning';
            next.step = step + 1;
            intervalMinutes = steps[next.step];
            next.due = now + intervalMinutes * MIN_MS;
          } else {
            next.state = 'review';
            next.step = 0;
            next.interval = s.graduatingInterval;
            next.ease = ease;
            intervalMinutes = next.interval * 1440;
            next.due = now + next.interval * DAY_MS;
          }
        } else {
          // Easy
          next.state = 'review';
          next.step = 0;
          next.interval = s.easyInterval;
          next.ease = ease;
          intervalMinutes = next.interval * 1440;
          next.due = now + next.interval * DAY_MS;
        }
      } else if (state === 'relearning') {
        if (rating === 1) {
          next.state = 'relearning';
          next.step = 0;
          intervalMinutes = steps[0];
          next.due = now + intervalMinutes * MIN_MS;
        } else if (rating === 2) {
          next.state = 'relearning';
          next.step = step;
          const cur = steps[Math.min(step, steps.length - 1)];
          const nxt = step + 1 < steps.length ? steps[step + 1] : cur * 2;
          intervalMinutes = Math.round((cur + nxt) / 2);
          next.due = now + intervalMinutes * MIN_MS;
        } else if (rating === 3) {
          if (step + 1 < steps.length) {
            next.state = 'relearning';
            next.step = step + 1;
            intervalMinutes = steps[next.step];
            next.due = now + intervalMinutes * MIN_MS;
          } else {
            next.state = 'review';
            next.step = 0;
            next.interval = Math.max(1, intervalDays);
            intervalMinutes = next.interval * 1440;
            next.due = now + next.interval * DAY_MS;
          }
        } else {
          next.state = 'review';
          next.step = 0;
          next.interval = Math.max(intervalDays + 1, s.easyInterval);
          intervalMinutes = next.interval * 1440;
          next.due = now + next.interval * DAY_MS;
        }
      } else {
        // Review state
        if (rating === 1) {
          next.state = 'relearning';
          next.step = 0;
          next.lapses = (next.lapses || 0) + 1;
          next.ease = Math.max(1.3, +(ease - 0.2).toFixed(2));
          next.interval = Math.max(1, Math.round(intervalDays * 0.5));
          intervalMinutes = steps[0];
          next.due = now + intervalMinutes * MIN_MS;
        } else if (rating === 2) {
          next.state = 'review';
          next.ease = Math.max(1.3, +(ease - 0.15).toFixed(2));
          next.interval = Math.max(intervalDays + 1, Math.round(intervalDays * 1.2));
          intervalMinutes = next.interval * 1440;
          next.due = now + next.interval * DAY_MS;
        } else if (rating === 3) {
          next.state = 'review';
          next.ease = ease;
          next.interval = Math.max(intervalDays + 1, Math.round(intervalDays * ease));
          intervalMinutes = next.interval * 1440;
          next.due = now + next.interval * DAY_MS;
        } else {
          next.state = 'review';
          next.ease = +(ease + 0.15).toFixed(2);
          next.interval = Math.max(intervalDays + 1, Math.round(intervalDays * ease * 1.3));
          intervalMinutes = next.interval * 1440;
          next.due = now + next.interval * DAY_MS;
        }
      }

      next.reps = (card.reps || 0) + 1;
      return { card: next, label: Utils.formatInterval(intervalMinutes), intervalMinutes };
    }
  };

  /* =======================================================
     MODULE 4: APP STATE (STORE)
     ======================================================= */
  const Store = {
    decks: [],
    notes: [],
    cards: [],
    reviews: [],
    collapsedDecks: new Set(),

    async loadAll() {
      await DB.open();
      [this.decks, this.notes, this.cards, this.reviews] = await Promise.all([
        DB.getAll('decks'),
        DB.getAll('notes'),
        DB.getAll('cards'),
        DB.getAll('reviews')
      ]);

      if (!this.decks.length) {
        await this.seedStarterData();
      } else {
        // Auto-repair any orphan nested decks from earlier versions
        for (const d of [...this.decks]) {
          if (d.name.includes('::')) await this.ensureDeck(d.name);
        }
      }
    },

    async seedStarterData() {
      const chemOrganic = await this.ensureDeck('Chemistry::Organic');
      const vocabDeck = await this.ensureDeck('Vocabulary');

      await this.createNote({
        deckId: chemOrganic.id,
        type: 'basic',
        front: 'What is the chemical formula and molar mass of water?',
        back: 'H<sub>2</sub>O, approximately <b>18 g/mol</b>',
        tags: ['chemistry', 'basics']
      });
      await this.createNote({
        deckId: chemOrganic.id,
        type: 'cloze',
        front: 'General formula for alkanes: {{c1::C<sub>n</sub>H<sub>2n+2</sub>::formula}}',
        back: 'Saturated hydrocarbons',
        tags: ['alkanes']
      });
      await this.createNote({
        deckId: vocabDeck.id,
        type: 'reverse',
        front: 'Resilient',
        back: 'Able to recover quickly from difficulties',
        tags: ['adjectives']
      });
    },

    getDeckById(id) {
      return this.decks.find(d => d.id === id);
    },

    getDeckByName(name) {
      const norm = name.trim().toLowerCase();
      return this.decks.find(d => d.name.trim().toLowerCase() === norm);
    },

    getNoteById(id) {
      return this.notes.find(n => n.id === id);
    },

    getDescendantDeckIds(deckId) {
      const target = this.getDeckById(deckId);
      if (!target) return [deckId];
      const prefix = target.name + '::';
      return this.decks
        .filter(d => d.id === deckId || d.name.startsWith(prefix))
        .map(d => d.id);
    },

    /** Creates deck and all missing parent decks for :: paths */
    async ensureDeck(name) {
      const parts = String(name)
        .split('::')
        .map(p => p.trim())
        .filter(Boolean);
      if (!parts.length) return null;

      let lastDeck = null;
      const toCreate = [];
      for (let i = 1; i <= parts.length; i++) {
        const fullName = parts.slice(0, i).join('::');
        let existing = this.getDeckByName(fullName);
        if (!existing) {
          existing = {
            id: Utils.uid('deck'),
            name: fullName,
            settings: SM2.defaultSettings(),
            createdAt: Date.now()
          };
          this.decks.push(existing);
          toCreate.push(existing);
        }
        lastDeck = existing;
      }
      if (toCreate.length) await DB.putMany('decks', toCreate);
      return lastDeck;
    },

    async renameDeck(deckId, newName) {
      const deck = this.getDeckById(deckId);
      if (!deck) return;
      const parts = String(newName)
        .split('::')
        .map(p => p.trim())
        .filter(Boolean);
      if (!parts.length) return;
      const clean = parts.join('::');

      // Ensure parent decks exist if moved under a new hierarchy
      if (parts.length > 1) {
        await this.ensureDeck(parts.slice(0, -1).join('::'));
      }

      const oldPrefix = deck.name + '::';
      const toUpdate = [];
      for (const d of this.decks) {
        if (d.id === deck.id) {
          d.name = clean;
          toUpdate.push(d);
        } else if (d.name.startsWith(oldPrefix)) {
          d.name = clean + '::' + d.name.slice(oldPrefix.length);
          toUpdate.push(d);
        }
      }
      await DB.putMany('decks', toUpdate);
    },

    async deleteDeckCascade(deckId) {
      const ids = new Set(this.getDescendantDeckIds(deckId));
      const notesToDel = this.notes.filter(n => ids.has(n.deckId)).map(n => n.id);
      const cardsToDel = this.cards.filter(c => ids.has(c.deckId)).map(c => c.id);

      for (const id of ids) await DB.remove('decks', id);
      for (const id of notesToDel) await DB.remove('notes', id);
      for (const id of cardsToDel) await DB.remove('cards', id);

      this.decks = this.decks.filter(d => !ids.has(d.id));
      this.notes = this.notes.filter(n => !ids.has(n.deckId));
      this.cards = this.cards.filter(c => !ids.has(c.deckId));
    },

    buildCardsForNote(note, existingCards = []) {
      const deck = this.getDeckById(note.deckId);
      const defaultEase = (deck && deck.settings && deck.settings.easeFactor) || 2.5;
      let ords = [0];
      if (note.type === 'reverse') ords = [0, 1];
      if (note.type === 'cloze') {
        const nums = Utils.getClozeNumbers(note.front);
        ords = nums.length ? nums : [1];
      }

      const byOrd = new Map(existingCards.map(c => [c.ord, c]));
      const kept = [];
      const removed = [];

      for (const ord of ords) {
        if (byOrd.has(ord)) {
          const c = byOrd.get(ord);
          c.deckId = note.deckId;
          kept.push(c);
          byOrd.delete(ord);
        } else {
          kept.push({
            id: Utils.uid('card'),
            noteId: note.id,
            deckId: note.deckId,
            ord,
            state: 'new',
            step: 0,
            due: Date.now(),
            interval: 0,
            ease: defaultEase,
            reps: 0,
            lapses: 0,
            createdAt: Date.now()
          });
        }
      }
      for (const leftover of byOrd.values()) removed.push(leftover);
      return { kept, removed };
    },

    async createNote({ deckId, type, front, back, tags = [] }) {
      const note = {
        id: Utils.uid('note'),
        deckId,
        type,
        front: Utils.sanitizeHtml(front),
        back: Utils.sanitizeHtml(back),
        tags,
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      const { kept } = this.buildCardsForNote(note, []);
      await DB.put('notes', note);
      await DB.putMany('cards', kept);
      this.notes.push(note);
      this.cards.push(...kept);
      return note;
    },

    async updateNote(noteId, patch) {
      const note = this.getNoteById(noteId);
      if (!note) return;
      const sanitized = { ...patch };
      if (typeof sanitized.front === 'string') sanitized.front = Utils.sanitizeHtml(sanitized.front);
      if (typeof sanitized.back === 'string') sanitized.back = Utils.sanitizeHtml(sanitized.back);

      Object.assign(note, sanitized, { updatedAt: Date.now() });
      const existing = this.cards.filter(c => c.noteId === noteId);
      const { kept, removed } = this.buildCardsForNote(note, existing);

      await DB.put('notes', note);
      await DB.putMany('cards', kept);
      for (const r of removed) await DB.remove('cards', r.id);

      const remIds = new Set(removed.map(r => r.id));
      const keptIds = new Set(kept.map(k => k.id));
      this.cards = this.cards.filter(c => !remIds.has(c.id) && !keptIds.has(c.id)).concat(kept);
      return note;
    },

    async deleteCards(cardIds) {
      const idSet = new Set(cardIds);
      const affectedNotes = new Set(this.cards.filter(c => idSet.has(c.id)).map(c => c.noteId));
      for (const id of idSet) await DB.remove('cards', id);
      this.cards = this.cards.filter(c => !idSet.has(c.id));

      for (const noteId of affectedNotes) {
        if (!this.cards.some(c => c.noteId === noteId)) {
          await DB.remove('notes', noteId);
          this.notes = this.notes.filter(n => n.id !== noteId);
        }
      }
    },

    getTodayStatsForDecks(deckIds) {
      const idSet = new Set(deckIds);
      const start = Utils.startOfToday();
      let newSeen = 0;
      let reviewsSeen = 0;
      for (const r of this.reviews) {
        if (r.timestamp >= start && idSet.has(r.deckId)) {
          if (r.kind === 'new') newSeen++;
          if (r.kind === 'review') reviewsSeen++;
        }
      }
      return { newSeen, reviewsSeen };
    },

    getDeckCounts(deckId) {
      const deck = this.getDeckById(deckId);
      const s = { ...SM2.defaultSettings(), ...(deck ? deck.settings : {}) };
      const ids = this.getDescendantDeckIds(deckId);
      const idSet = new Set(ids);
      const now = Date.now();
      const today = this.getTodayStatsForDecks(ids);

      let newAvail = 0;
      let learnDue = 0;
      let reviewDue = 0;

      for (const c of this.cards) {
        if (!idSet.has(c.deckId)) continue;
        if (c.state === 'new') newAvail++;
        else if ((c.state === 'learning' || c.state === 'relearning') && c.due <= now + LEARN_AHEAD_MS) {
          learnDue++;
        } else if (c.state === 'review' && c.due <= now) {
          reviewDue++;
        }
      }

      const newLimitLeft = Math.max(0, s.newPerDay - today.newSeen);
      const revLimitLeft = Math.max(0, s.maxReviews - today.reviewsSeen);

      return {
        newCount: Math.min(newAvail, newLimitLeft),
        learnCount: learnDue,
        reviewCount: Math.min(reviewDue, revLimitLeft)
      };
    }
  };

  /* =======================================================
     MODULE 5: UI HELPERS & NAVIGATION
     ======================================================= */
  const UI = {
    currentView: 'decks',

    toast(msg, type = 'info') {
      const wrap = document.getElementById('toastContainer');
      const el = document.createElement('div');
      el.className = `toast ${type}`;
      el.textContent = msg;
      wrap.appendChild(el);
      setTimeout(() => el.remove(), 3200);
    },

    openModal(id) {
      document.getElementById(id).classList.remove('hidden');
    },

    closeModal(id) {
      document.getElementById(id).classList.add('hidden');
    },

    showView(name) {
      this.currentView = name;
      document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
      const target = document.getElementById(`view-${name}`);
      if (target) target.classList.add('active');

      document.querySelectorAll('.nav-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.view === name);
      });

      if (name === 'decks') DecksView.render();
      if (name === 'browser') BrowserView.render();
      if (name === 'stats') StatsView.render();
      if (name === 'io') IO.fillDeckSelects();
    },

    fillDeckSelect(selectEl, includeAll = false, selectedId = '') {
      if (!selectEl) return;
      const sorted = [...Store.decks].sort((a, b) => a.name.localeCompare(b.name, 'en'));
      let html = includeAll ? '<option value="">All decks</option>' : '';
      html += sorted
        .map(d => `<option value="${d.id}" ${d.id === selectedId ? 'selected' : ''}>${Utils.escapeHtml(d.name)}</option>`)
        .join('');
      selectEl.innerHTML = html;
    },

    async initTheme() {
      const saved = await DB.getMeta('theme', 'light');
      document.documentElement.setAttribute('data-theme', saved);
      document.getElementById('btnTheme').textContent = saved === 'dark' ? '☀️' : '🌙';
    },

    async toggleTheme() {
      const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', cur);
      document.getElementById('btnTheme').textContent = cur === 'dark' ? '☀️' : '🌙';
      await DB.setMeta('theme', cur);
      if (this.currentView === 'stats') StatsView.render();
    }
  };

  /* =======================================================
     MODULE 6: DECKS VIEW (WITH :: NESTING)
     ======================================================= */
  const DecksView = {
    editingDeckId: null,
    settingsDeckId: null,

    render() {
      const list = document.getElementById('deckList');
      const empty = document.getElementById('decksEmpty');
      if (!Store.decks.length) {
        list.innerHTML = '';
        empty.classList.remove('hidden');
        return;
      }
      empty.classList.add('hidden');

      const sorted = [...Store.decks].sort((a, b) => a.name.localeCompare(b.name, 'en'));
      const hasChildren = name => sorted.some(d => d.name.startsWith(name + '::'));

      const visible = sorted.filter(d => {
        const parts = d.name.split('::');
        for (let i = 1; i < parts.length; i++) {
          const ancestor = parts.slice(0, i).join('::');
          if (Store.collapsedDecks.has(ancestor)) return false;
        }
        return true;
      });

      list.innerHTML = visible
        .map(d => {
          const parts = d.name.split('::');
          const depth = parts.length - 1;
          const shortName = parts[parts.length - 1];
          const counts = Store.getDeckCounts(d.id);
          const parent = hasChildren(d.name);
          const isCollapsed = Store.collapsedDecks.has(d.name);

          return `
            <div class="deck-row">
              <div class="deck-title-cell" style="padding-left: ${depth * 22}px">
                <button class="deck-toggle ${parent ? '' : 'placeholder'}" data-action="toggle" data-name="${Utils.escapeHtml(d.name)}" title="Expand/collapse">
                  ${isCollapsed ? '▸' : '▾'}
                </button>
                <button class="deck-name-btn" data-action="study" data-id="${d.id}" title="${Utils.escapeHtml(d.name)}">
                  ${Utils.escapeHtml(shortName)}
                </button>
              </div>
              <div class="deck-counts-cell">
                <span class="cnt new ${counts.newCount ? '' : 'zero'}">${counts.newCount}</span>
                <span class="cnt learn ${counts.learnCount ? '' : 'zero'}">${counts.learnCount}</span>
                <span class="cnt review ${counts.reviewCount ? '' : 'zero'}">${counts.reviewCount}</span>
              </div>
              <div class="deck-actions-cell">
                <button class="icon-btn-sm" data-action="add" data-id="${d.id}" title="Add card">+</button>
                <button class="icon-btn-sm" data-action="settings" data-id="${d.id}" title="Settings">⚙</button>
                <button class="icon-btn-sm" data-action="rename" data-id="${d.id}" title="Rename">✎</button>
                <button class="icon-btn-sm" data-action="delete" data-id="${d.id}" title="Delete">🗑</button>
              </div>
            </div>
          `;
        })
        .join('');
    },

    openCreateModal() {
      this.editingDeckId = null;
      document.getElementById('modalDeckTitle').textContent = 'New Deck';
      document.getElementById('deckNameInput').value = '';
      UI.openModal('modalDeck');
      setTimeout(() => document.getElementById('deckNameInput').focus(), 50);
    },

    openRenameModal(deckId) {
      const deck = Store.getDeckById(deckId);
      if (!deck) return;
      this.editingDeckId = deckId;
      document.getElementById('modalDeckTitle').textContent = 'Rename Deck';
      document.getElementById('deckNameInput').value = deck.name;
      UI.openModal('modalDeck');
      setTimeout(() => document.getElementById('deckNameInput').focus(), 50);
    },

    async saveDeck() {
      const name = document.getElementById('deckNameInput').value.trim();
      if (!name) return UI.toast('Please enter a deck name', 'error');

      if (this.editingDeckId) {
        await Store.renameDeck(this.editingDeckId, name);
        UI.toast('Deck renamed', 'success');
      } else {
        await Store.ensureDeck(name);
        UI.toast('Deck created', 'success');
      }
      UI.closeModal('modalDeck');
      this.render();
    },

    openSettings(deckId) {
      const deck = Store.getDeckById(deckId);
      if (!deck) return;
      this.settingsDeckId = deckId;
      const s = { ...SM2.defaultSettings(), ...(deck.settings || {}) };
      document.getElementById('modalDeckSettingsTitle').textContent = `Settings: ${deck.name}`;
      document.getElementById('setNewPerDay').value = s.newPerDay;
      document.getElementById('setMaxReviews').value = s.maxReviews;
      document.getElementById('setSteps').value = s.steps;
      document.getElementById('setEase').value = Math.round(s.easeFactor * 100);
      document.getElementById('setGraduating').value = s.graduatingInterval;
      document.getElementById('setEasyInt').value = s.easyInterval;
      UI.openModal('modalDeckSettings');
    },

    async saveSettings() {
      const deck = Store.getDeckById(this.settingsDeckId);
      if (!deck) return;
      const newPerDayRaw = parseInt(document.getElementById('setNewPerDay').value, 10);
      const maxRevRaw = parseInt(document.getElementById('setMaxReviews').value, 10);
      const easeRaw = parseFloat(document.getElementById('setEase').value);
      const gradRaw = parseInt(document.getElementById('setGraduating').value, 10);
      const easyRaw = parseInt(document.getElementById('setEasyInt').value, 10);

      deck.settings = {
        newPerDay: Number.isNaN(newPerDayRaw) ? 20 : Math.max(0, newPerDayRaw),
        maxReviews: Number.isNaN(maxRevRaw) ? 200 : Math.max(0, maxRevRaw),
        steps: document.getElementById('setSteps').value.trim() || '1 10',
        easeFactor: Number.isNaN(easeRaw) ? 2.5 : Math.max(1.3, easeRaw / 100),
        graduatingInterval: Number.isNaN(gradRaw) ? 1 : Math.max(1, gradRaw),
        easyInterval: Number.isNaN(easyRaw) ? 4 : Math.max(1, easyRaw)
      };
      await DB.put('decks', deck);
      UI.closeModal('modalDeckSettings');
      UI.toast('Settings saved', 'success');
      this.render();
    }
  };

  /* =======================================================
     MODULE 7: NOTE / CARD EDITOR (TOUCH-SAFE SELECTION)
     ======================================================= */
  const NoteEditor = {
    editingNoteId: null,
    onSavedCallback: null,
    lastFocusedEditor: null,
    savedRange: null,

    getActiveEditor() {
      if (this.lastFocusedEditor && document.body.contains(this.lastFocusedEditor)) {
        return this.lastFocusedEditor;
      }
      return document.getElementById('noteFront');
    },

    captureSelection() {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      const frontEl = document.getElementById('noteFront');
      const backEl = document.getElementById('noteBack');
      if (frontEl.contains(range.commonAncestorContainer)) {
        this.lastFocusedEditor = frontEl;
        this.savedRange = range.cloneRange();
      } else if (backEl.contains(range.commonAncestorContainer)) {
        this.lastFocusedEditor = backEl;
        this.savedRange = range.cloneRange();
      }
    },

    restoreSelection(targetEditor) {
      const editor = targetEditor || this.getActiveEditor();
      editor.focus();
      if (this.savedRange && editor.contains(this.savedRange.commonAncestorContainer)) {
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(this.savedRange);
      }
    },

    openCreate(defaultDeckId = '', onSaved = null) {
      if (!Store.decks.length) {
        UI.toast('Create a deck first', 'error');
        return;
      }
      this.editingNoteId = null;
      this.onSavedCallback = onSaved;
      this.savedRange = null;
      document.getElementById('modalNoteTitle').textContent = 'New Card';
      UI.fillDeckSelect(document.getElementById('noteDeckSelect'), false, defaultDeckId || Store.decks[0].id);
      document.getElementById('noteTypeSelect').value = 'basic';
      const frontEl = document.getElementById('noteFront');
      frontEl.innerHTML = '';
      document.getElementById('noteBack').innerHTML = '';
      document.getElementById('noteTags').value = '';
      document.getElementById('btnSaveNoteAddAnother').classList.remove('hidden');
      this.lastFocusedEditor = frontEl;
      this.updateLabels();
      UI.openModal('modalNote');
      setTimeout(() => frontEl.focus(), 50);
    },

    openEdit(noteId, onSaved = null) {
      const note = Store.getNoteById(noteId);
      if (!note) return;
      this.editingNoteId = noteId;
      this.onSavedCallback = onSaved;
      this.savedRange = null;
      document.getElementById('modalNoteTitle').textContent = 'Edit Card';
      UI.fillDeckSelect(document.getElementById('noteDeckSelect'), false, note.deckId);
      document.getElementById('noteTypeSelect').value = note.type;
      const frontEl = document.getElementById('noteFront');
      frontEl.innerHTML = note.front;
      document.getElementById('noteBack').innerHTML = note.back;
      document.getElementById('noteTags').value = (note.tags || []).join(', ');
      document.getElementById('btnSaveNoteAddAnother').classList.add('hidden');
      this.lastFocusedEditor = frontEl;
      this.updateLabels();
      UI.openModal('modalNote');
    },

    updateLabels() {
      const type = document.getElementById('noteTypeSelect').value;
      const frontLabel = document.getElementById('noteFrontLabel');
      const backLabel = document.getElementById('noteBackLabel');
      if (type === 'cloze') {
        frontLabel.textContent = 'Cloze text — e.g. {{c1::H₂O}}';
        backLabel.textContent = 'Extra note (optional)';
      } else if (type === 'reverse') {
        frontLabel.textContent = 'Front (also creates a reversed card)';
        backLabel.textContent = 'Back';
      } else {
        frontLabel.textContent = 'Front (question)';
        backLabel.textContent = 'Back (answer)';
      }
    },

    insertCloze() {
      const frontEl = document.getElementById('noteFront');
      // Always insert Cloze deletions into Front
      this.restoreSelection(frontEl);
      const sel = window.getSelection();
      const inFront = sel && sel.rangeCount > 0 && frontEl.contains(sel.getRangeAt(0).commonAncestorContainer);
      const text = inFront ? sel.toString() : '';
      const nums = Utils.getClozeNumbers(frontEl.innerHTML);
      const nextNum = nums.length ? Math.max(...nums) + 1 : 1;
      const snippet = `{{c${nextNum}::${text || 'text'}}}`;

      if (!inFront) {
        frontEl.focus();
        const range = document.createRange();
        range.selectNodeContents(frontEl);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      document.execCommand('insertText', false, snippet);
      this.captureSelection();
    },

    insertImage(file) {
      if (!file) return;
      const targetEditor = this.getActiveEditor();
      const reader = new FileReader();
      reader.onload = e => {
        const img = new Image();
        img.onload = () => {
          // Compress as JPEG for universal iOS/iPadOS/Android compatibility
          const maxW = 900;
          const scale = img.width > maxW ? maxW / img.width : 1;
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          this.restoreSelection(targetEditor);
          document.execCommand('insertHTML', false, `<img src="${dataUrl}" alt="card image" />`);
          this.captureSelection();
        };
        img.onerror = () => UI.toast('Failed to load image', 'error');
        img.src = e.target.result;
      };
      reader.readAsDataURL(file);
    },

    async save(keepOpen = false) {
      const deckId = document.getElementById('noteDeckSelect').value;
      const type = document.getElementById('noteTypeSelect').value;
      const front = document.getElementById('noteFront').innerHTML.trim();
      const back = document.getElementById('noteBack').innerHTML.trim();
      const tags = Utils.parseTags(document.getElementById('noteTags').value);

      if (!Utils.stripHtml(front) && !front.includes('<img')) {
        return UI.toast('Front side cannot be empty', 'error');
      }
      if (type !== 'cloze' && !Utils.stripHtml(back) && !back.includes('<img')) {
        return UI.toast('Back side cannot be empty', 'error');
      }
      if (type === 'cloze' && !Utils.getClozeNumbers(front).length) {
        return UI.toast('Add at least one cloze deletion like {{c1::text}}', 'error');
      }

      if (this.editingNoteId) {
        await Store.updateNote(this.editingNoteId, { deckId, type, front, back, tags });
        UI.toast('Card updated', 'success');
      } else {
        await Store.createNote({ deckId, type, front, back, tags });
        UI.toast('Card added', 'success');
      }

      if (this.onSavedCallback) this.onSavedCallback();
      if (UI.currentView === 'decks') DecksView.render();
      if (UI.currentView === 'browser') BrowserView.render();

      if (keepOpen) {
        const frontEl = document.getElementById('noteFront');
        frontEl.innerHTML = '';
        document.getElementById('noteBack').innerHTML = '';
        this.lastFocusedEditor = frontEl;
        this.savedRange = null;
        frontEl.focus();
      } else {
        UI.closeModal('modalNote');
      }
    }
  };

  /* =======================================================
     MODULE 8: STUDY MODE
     ======================================================= */
  const StudyView = {
    deckId: null,
    currentCard: null,
    showingAnswer: false,
    undoStack: [],

    start(deckId) {
      this.deckId = deckId;
      this.undoStack = [];
      const deck = Store.getDeckById(deckId);
      if (!deck) return;
      document.getElementById('studyDeckTitle').textContent = deck.name;
      UI.showView('study');
      this.nextCard();
    },

    getNextCardAndCounts() {
      const deck = Store.getDeckById(this.deckId);
      const s = { ...SM2.defaultSettings(), ...(deck ? deck.settings : {}) };
      const ids = Store.getDescendantDeckIds(this.deckId);
      const idSet = new Set(ids);
      const now = Date.now();
      const today = Store.getTodayStatsForDecks(ids);

      const newList = [];
      const learnDueList = [];
      const learnAheadList = [];
      const revList = [];

      for (const c of Store.cards) {
        if (!idSet.has(c.deckId)) continue;
        if (c.state === 'new') {
          newList.push(c);
        } else if (c.state === 'learning' || c.state === 'relearning') {
          if (c.due <= now) learnDueList.push(c);
          else if (c.due <= now + LEARN_AHEAD_MS) learnAheadList.push(c);
        } else if (c.state === 'review' && c.due <= now) {
          revList.push(c);
        }
      }

      learnDueList.sort((a, b) => a.due - b.due);
      learnAheadList.sort((a, b) => a.due - b.due);
      revList.sort((a, b) => a.due - b.due);
      newList.sort((a, b) => a.createdAt - b.createdAt);

      const newLeft = Math.max(0, s.newPerDay - today.newSeen);
      const revLeft = Math.max(0, s.maxReviews - today.reviewsSeen);

      const counts = {
        newCount: Math.min(newList.length, newLeft),
        learnCount: learnDueList.length + learnAheadList.length,
        reviewCount: Math.min(revList.length, revLeft)
      };

      // Priority: due learning -> review -> new -> learn-ahead
      let pick = null;
      if (learnDueList.length) pick = learnDueList[0];
      else if (counts.reviewCount > 0) pick = revList[0];
      else if (counts.newCount > 0) pick = newList[0];
      else if (learnAheadList.length) pick = learnAheadList[0];

      return { card: pick, counts };
    },

    renderCounters(counts) {
      const el = document.getElementById('studyCounters');
      el.innerHTML = `
        <span class="cnt new" title="New">${counts.newCount}</span>
        <span class="cnt learn" title="Learning">${counts.learnCount}</span>
        <span class="cnt review" title="Due for review">${counts.reviewCount}</span>
      `;
    },

    renderCardSides(card) {
      const note = Store.getNoteById(card.noteId);
      if (!note) return { front: '', back: '', label: '', tags: '' };

      let front = note.front;
      let back = note.back;
      let label = 'Basic';

      if (note.type === 'reverse') {
        label = card.ord === 1 ? 'Reversed' : 'Forward';
        if (card.ord === 1) {
          front = note.back;
          back = note.front;
        }
      } else if (note.type === 'cloze') {
        label = `Cloze #${card.ord}`;
        front = Utils.renderCloze(note.front, card.ord, false);
        back =
          Utils.renderCloze(note.front, card.ord, true) +
          (note.back ? `<div class="muted" style="margin-top:12px">${note.back}</div>` : '');
      }

      return {
        front,
        back,
        label,
        tags: (note.tags || []).map(t => `#${t}`).join(' ')
      };
    },

    displayCard(card, counts) {
      this.currentCard = card;
      this.showingAnswer = false;
      this.renderCounters(counts);
      document.getElementById('btnUndo').disabled = this.undoStack.length === 0;

      document.getElementById('studyStage').classList.remove('hidden');
      document.getElementById('studyControls').classList.remove('hidden');
      document.getElementById('studyDone').classList.add('hidden');

      const view = this.renderCardSides(card);
      document.getElementById('studyCardType').textContent = view.label;
      document.getElementById('studyCardTags').textContent = view.tags;
      document.getElementById('studyFront').innerHTML = view.front;
      document.getElementById('studyBack').innerHTML = view.back;
      document.getElementById('studyDivider').classList.add('hidden');
      document.getElementById('studyBack').classList.add('hidden');

      document.getElementById('btnShowAnswer').classList.remove('hidden');
      document.getElementById('ratingGrid').classList.add('hidden');

      // Preview next interval under each rating button
      const deck = Store.getDeckById(card.deckId);
      const settings = deck ? deck.settings : SM2.defaultSettings();
      for (let r = 1; r <= 4; r++) {
        document.getElementById(`int-${r}`).textContent = SM2.schedule(card, settings, r).label;
      }
    },

    nextCard() {
      const { card, counts } = this.getNextCardAndCounts();
      if (!card) {
        this.currentCard = null;
        this.renderCounters(counts);
        document.getElementById('btnUndo').disabled = this.undoStack.length === 0;
        document.getElementById('studyStage').classList.add('hidden');
        document.getElementById('studyControls').classList.add('hidden');
        document.getElementById('studyDone').classList.remove('hidden');
        return;
      }
      this.displayCard(card, counts);
    },

    showAnswer() {
      if (!this.currentCard || this.showingAnswer) return;
      this.showingAnswer = true;
      document.getElementById('studyDivider').classList.remove('hidden');
      document.getElementById('studyBack').classList.remove('hidden');
      document.getElementById('btnShowAnswer').classList.add('hidden');
      document.getElementById('ratingGrid').classList.remove('hidden');
    },

    async answer(rating) {
      if (!this.currentCard || !this.showingAnswer) return;
      const card = this.currentCard;
      const prevCard = { ...card };
      const deck = Store.getDeckById(card.deckId);
      const settings = deck ? deck.settings : SM2.defaultSettings();
      const { card: updated } = SM2.schedule(card, settings, rating);

      const review = {
        id: Utils.uid('rev'),
        cardId: card.id,
        deckId: card.deckId,
        rating,
        timestamp: Date.now(),
        prevState: prevCard.state,
        kind: prevCard.state === 'new' ? 'new' : prevCard.state === 'review' ? 'review' : 'learn',
        prevInterval: prevCard.interval || 0,
        newInterval: updated.interval || 0
      };

      await DB.put('cards', updated);
      await DB.put('reviews', review);

      const idx = Store.cards.findIndex(c => c.id === card.id);
      if (idx !== -1) Store.cards[idx] = updated;
      Store.reviews.push(review);

      this.undoStack.push({ prevCard, reviewId: review.id });
      this.nextCard();
    },

    async undo() {
      if (!this.undoStack.length) return;
      const { prevCard, reviewId } = this.undoStack.pop();
      await DB.put('cards', prevCard);
      await DB.remove('reviews', reviewId);

      const idx = Store.cards.findIndex(c => c.id === prevCard.id);
      if (idx !== -1) Store.cards[idx] = prevCard;
      Store.reviews = Store.reviews.filter(r => r.id !== reviewId);

      UI.toast('Last answer undone');
      const { counts } = this.getNextCardAndCounts();
      this.displayCard(prevCard, counts);
    }
  };

  /* =======================================================
     MODULE 9: CARD BROWSER
     ======================================================= */
  const BrowserView = {
    sortField: 'due',
    sortDir: 1,
    selectedIds: new Set(),

    render() {
      UI.fillDeckSelect(document.getElementById('browserDeckFilter'), true, document.getElementById('browserDeckFilter').value);
      UI.fillDeckSelect(document.getElementById('bulkTargetDeck'), false);

      const query = document.getElementById('browserSearch').value.trim().toLowerCase();
      const deckFilter = document.getElementById('browserDeckFilter').value;
      const stateFilter = document.getElementById('browserStateFilter').value;

      const allowedDecks = deckFilter ? new Set(Store.getDescendantDeckIds(deckFilter)) : null;

      // Drop stale selections
      const existingCardIds = new Set(Store.cards.map(c => c.id));
      for (const id of [...this.selectedIds]) {
        if (!existingCardIds.has(id)) this.selectedIds.delete(id);
      }

      let rows = Store.cards
        .map(c => {
          const note = Store.getNoteById(c.noteId);
          const deck = Store.getDeckById(c.deckId);
          if (!note || !deck) return null;
          const frontText = Utils.stripHtml(note.type === 'reverse' && c.ord === 1 ? note.back : note.front);
          const backText = Utils.stripHtml(note.type === 'reverse' && c.ord === 1 ? note.front : note.back);
          return { card: c, note, deck, frontText, backText };
        })
        .filter(Boolean);

      if (allowedDecks) rows = rows.filter(r => allowedDecks.has(r.card.deckId));
      if (stateFilter) rows = rows.filter(r => r.card.state === stateFilter);
      if (query) {
        rows = rows.filter(r =>
          r.frontText.toLowerCase().includes(query) ||
          r.backText.toLowerCase().includes(query) ||
          r.deck.name.toLowerCase().includes(query) ||
          (r.note.tags || []).some(t => t.toLowerCase().includes(query))
        );
      }

      rows.sort((a, b) => {
        switch (this.sortField) {
          case 'front': return a.frontText.localeCompare(b.frontText, 'en') * this.sortDir;
          case 'deck': return a.deck.name.localeCompare(b.deck.name, 'en') * this.sortDir;
          case 'state': return a.card.state.localeCompare(b.card.state) * this.sortDir;
          case 'interval': return ((a.card.interval || 0) - (b.card.interval || 0)) * this.sortDir;
          default: return ((a.card.due || 0) - (b.card.due || 0)) * this.sortDir;
        }
      });

      document.getElementById('browserSummary').textContent = `Showing ${rows.length} of ${Store.cards.length} cards`;

      const stateLabels = {
        new: 'New',
        learning: 'Learning',
        review: 'Review',
        relearning: 'Relearning'
      };

      const tbody = document.getElementById('browserBody');
      tbody.innerHTML = rows
        .map(r => {
          const checked = this.selectedIds.has(r.card.id) ? 'checked' : '';
          return `
            <tr>
              <td class="col-check"><input type="checkbox" class="row-check" data-id="${r.card.id}" ${checked} /></td>
              <td class="front-cell" title="${Utils.escapeHtml(r.frontText)}">${Utils.escapeHtml(r.frontText || '—')}</td>
              <td>${Utils.escapeHtml(r.deck.name)}</td>
              <td><span class="state-pill state-${r.card.state}">${stateLabels[r.card.state] || r.card.state}</span></td>
              <td>${r.card.interval ? `${r.card.interval}d` : '—'}</td>
              <td>${Utils.formatDue(r.card.due, r.card.state)}</td>
              <td>${Utils.escapeHtml((r.note.tags || []).join(', '))}</td>
              <td>
                <button class="icon-btn-sm" data-bedit="${r.note.id}" title="Edit">✎</button>
                <button class="icon-btn-sm" data-bdel="${r.card.id}" title="Delete">🗑</button>
              </td>
            </tr>
          `;
        })
        .join('');

      const selectAll = document.getElementById('browserSelectAll');
      selectAll.checked = rows.length > 0 && rows.every(r => this.selectedIds.has(r.card.id));

      this.updateBulkBar();
    },

    updateBulkBar() {
      const bar = document.getElementById('bulkBar');
      const count = this.selectedIds.size;
      bar.classList.toggle('hidden', count === 0);
      document.getElementById('bulkCount').textContent = `Selected: ${count}`;
    },

    /** Moves selected notes and all of their sibling cards together */
    async bulkMove() {
      const targetDeckId = document.getElementById('bulkTargetDeck').value;
      if (!targetDeckId || !this.selectedIds.size) return;

      const noteIds = new Set(
        Store.cards.filter(c => this.selectedIds.has(c.id)).map(c => c.noteId)
      );

      const updatedCards = [];
      for (const c of Store.cards) {
        if (noteIds.has(c.noteId)) {
          c.deckId = targetDeckId;
          updatedCards.push(c);
        }
      }
      const updatedNotes = [];
      for (const n of Store.notes) {
        if (noteIds.has(n.id)) {
          n.deckId = targetDeckId;
          updatedNotes.push(n);
        }
      }

      await DB.putMany('cards', updatedCards);
      await DB.putMany('notes', updatedNotes);
      this.selectedIds.clear();
      UI.toast(`Moved ${updatedCards.length} card(s)`, 'success');
      this.render();
    },

    async bulkAddTag() {
      const tagStr = document.getElementById('bulkTagInput').value.trim();
      const newTags = Utils.parseTags(tagStr);
      if (!newTags.length || !this.selectedIds.size) return;
      const noteIds = new Set(Store.cards.filter(c => this.selectedIds.has(c.id)).map(c => c.noteId));
      const updated = [];
      for (const n of Store.notes) {
        if (noteIds.has(n.id)) {
          n.tags = [...new Set([...(n.tags || []), ...newTags])];
          updated.push(n);
        }
      }
      await DB.putMany('notes', updated);
      document.getElementById('bulkTagInput').value = '';
      UI.toast('Tags added', 'success');
      this.render();
    },

    async bulkDelete() {
      if (!this.selectedIds.size) return;
      if (!confirm(`Delete selected cards (${this.selectedIds.size})?`)) return;
      await Store.deleteCards([...this.selectedIds]);
      this.selectedIds.clear();
      UI.toast('Cards deleted', 'success');
      this.render();
    }
  };

  /* =======================================================
     MODULE 10: STATISTICS, CHART & HEATMAP
     ======================================================= */
  const StatsView = {
    render() {
      const todayKey = Utils.dateKey();
      const byDay = new Map();
      for (const r of Store.reviews) {
        const k = Utils.dateKey(r.timestamp);
        byDay.set(k, (byDay.get(k) || 0) + 1);
      }

      document.getElementById('statToday').textContent = byDay.get(todayKey) || 0;

      let streak = 0;
      let cursor = Utils.startOfToday();
      if (!byDay.has(Utils.dateKey(cursor))) cursor -= DAY_MS;
      while (byDay.has(Utils.dateKey(cursor))) {
        streak++;
        cursor -= DAY_MS;
      }
      document.getElementById('statStreak').textContent = `${streak} d`;

      const total = Store.cards.length;
      let newC = 0, learnC = 0, youngC = 0, matureC = 0;
      for (const c of Store.cards) {
        if (c.state === 'new') newC++;
        else if (c.state === 'learning' || c.state === 'relearning') learnC++;
        else if ((c.interval || 0) >= 21) matureC++;
        else youngC++;
      }
      document.getElementById('statTotalCards').textContent = total;
      document.getElementById('statMaturePct').textContent = total ? `${Math.round((matureC / total) * 100)}%` : '0%';

      const pct = n => (total ? (n / total) * 100 : 0);
      document.getElementById('distBar').innerHTML = `
        <div class="dist-seg new" style="width:${pct(newC)}%"></div>
        <div class="dist-seg learn" style="width:${pct(learnC)}%"></div>
        <div class="dist-seg young" style="width:${pct(youngC)}%"></div>
        <div class="dist-seg mature" style="width:${pct(matureC)}%"></div>
      `;
      document.getElementById('distLegend').innerHTML = `
        <span><span class="dist-dot" style="background:var(--new)"></span>New: <b>${newC}</b></span>
        <span><span class="dist-dot" style="background:var(--learn)"></span>Learning: <b>${learnC}</b></span>
        <span><span class="dist-dot" style="background:#86efac"></span>Young (&lt;21d): <b>${youngC}</b></span>
        <span><span class="dist-dot" style="background:var(--review)"></span>Mature (≥21d): <b>${matureC}</b></span>
      `;

      this.draw30DaysChart(byDay);
      this.drawHeatmap(byDay);
    },

    draw30DaysChart(byDay) {
      const canvas = document.getElementById('chart30Days');
      const ctx = canvas.getContext('2d');
      const W = canvas.width;
      const H = canvas.height;
      ctx.clearRect(0, 0, W, H);

      const styles = getComputedStyle(document.documentElement);
      const primary = styles.getPropertyValue('--primary').trim();
      const muted = styles.getPropertyValue('--text-muted').trim();
      const border = styles.getPropertyValue('--border').trim();

      const days = [];
      const today = Utils.startOfToday();
      for (let i = 29; i >= 0; i--) {
        const ts = today - i * DAY_MS;
        days.push({ ts, count: byDay.get(Utils.dateKey(ts)) || 0 });
      }
      const maxVal = Math.max(5, ...days.map(d => d.count));

      const padL = 38, padR = 12, padT = 18, padB = 28;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;

      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      ctx.fillStyle = muted;
      ctx.font = '12px sans-serif';
      for (let i = 0; i <= 4; i++) {
        const y = padT + (plotH * i) / 4;
        const val = Math.round(maxVal * (1 - i / 4));
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(W - padR, y);
        ctx.stroke();
        ctx.fillText(String(val), 6, y + 4);
      }

      const barStep = plotW / days.length;
      const barW = Math.max(6, barStep * 0.68);
      days.forEach((d, idx) => {
        const h = (d.count / maxVal) * plotH;
        const x = padL + idx * barStep + (barStep - barW) / 2;
        const y = padT + plotH - h;
        ctx.fillStyle = d.count > 0 ? primary : border;
        ctx.fillRect(x, y, barW, Math.max(d.count > 0 ? 3 : 1, h));

        if (idx % 5 === 0 || idx === 29) {
          const dt = new Date(d.ts);
          const lbl = `${dt.getMonth() + 1}/${dt.getDate()}`;
          ctx.fillStyle = muted;
          ctx.fillText(lbl, x - 4, H - 8);
        }
      });
    },

    drawHeatmap(byDay) {
      const grid = document.getElementById('heatmapGrid');
      const today = Utils.startOfToday();
      const cells = [];
      for (let i = 179; i >= 0; i--) {
        const ts = today - i * DAY_MS;
        const k = Utils.dateKey(ts);
        const count = byDay.get(k) || 0;
        let lvl = 0;
        if (count >= 1 && count <= 4) lvl = 1;
        else if (count >= 5 && count <= 14) lvl = 2;
        else if (count >= 15 && count <= 29) lvl = 3;
        else if (count >= 30) lvl = 4;
        const word = count === 1 ? 'review' : 'reviews';
        cells.push(`<div class="hm-cell lvl-${lvl}" title="${k}: ${count} ${word}"></div>`);
      }
      grid.innerHTML = cells.join('');
    }
  };

  /* =======================================================
     MODULE 11: IMPORT, EXPORT & BACKUP
     ======================================================= */
  const IO = {
    fillDeckSelects() {
      UI.fillDeckSelect(document.getElementById('txtImportDeck'), false);
      UI.fillDeckSelect(document.getElementById('fileImportDeck'), false);
    },

    async importText() {
      const deckId = document.getElementById('txtImportDeck').value;
      const type = document.getElementById('txtImportType').value;
      const raw = document.getElementById('txtImportArea').value;
      if (!deckId) return UI.toast('Select a target deck', 'error');

      const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
      let imported = 0;
      for (const line of lines) {
        const sep = line.includes(';') ? ';' : '\t';
        const parts = line.split(sep);
        if (parts.length < 2) continue;
        const front = Utils.escapeHtml(parts[0].trim());
        const back = Utils.escapeHtml(parts.slice(1).join(sep).trim());
        if (!front || !back) continue;
        await Store.createNote({ deckId, type, front, back, tags: [] });
        imported++;
      }
      document.getElementById('txtImportArea').value = '';
      UI.toast(`Imported ${imported} note(s)`, imported ? 'success' : 'error');
    },

    async importFile(file) {
      if (!file) return;
      const defaultDeckId = document.getElementById('fileImportDeck').value;
      const text = (await file.text()).replace(/^\uFEFF/, '');
      let imported = 0;

      try {
        if (file.name.toLowerCase().endsWith('.json')) {
          const data = JSON.parse(text);
          const list = Array.isArray(data) ? data : data.notes || [];
          for (const item of list) {
            const deck = item.deck ? await Store.ensureDeck(item.deck) : Store.getDeckById(defaultDeckId);
            if (!deck || !item.front) continue;
            await Store.createNote({
              deckId: deck.id,
              type: ['basic', 'reverse', 'cloze'].includes(item.type) ? item.type : 'basic',
              front: String(item.front),
              back: String(item.back || ''),
              tags: Array.isArray(item.tags) ? item.tags : Utils.parseTags(item.tags || '')
            });
            imported++;
          }
        } else {
          // CSV or TXT
          const lines = text.split(/\r?\n/).filter(l => l.trim());
          const first = lines[0] || '';
          const isStandardCSV = /^"?deck"?\s*,\s*"?type"?/i.test(first);
          const delimiter = isStandardCSV ? ',' : (first.includes(';') ? ';' : ',');
          const hasHeader = /^"?(deck|front|question)"?/i.test(first);
          const startIdx = hasHeader ? 1 : 0;

          for (let i = startIdx; i < lines.length; i++) {
            const cols = Utils.parseCSVLine(lines[i], delimiter);
            if (cols.length >= 4) {
              const deck = cols[0].trim() ? await Store.ensureDeck(cols[0].trim()) : Store.getDeckById(defaultDeckId);
              if (!deck) continue;
              const rawType = cols[1].trim().toLowerCase();
              await Store.createNote({
                deckId: deck.id,
                type: ['basic', 'reverse', 'cloze'].includes(rawType) ? rawType : 'basic',
                front: cols[2].trim(),
                back: cols[3].trim(),
                tags: Utils.parseTags(cols[4] || '')
              });
              imported++;
            } else if (cols.length >= 2) {
              await Store.createNote({
                deckId: defaultDeckId,
                type: 'basic',
                front: cols[0].trim(),
                back: cols[1].trim(),
                tags: []
              });
              imported++;
            }
          }
        }
        UI.toast(`Imported ${imported} note(s)`, 'success');
        this.fillDeckSelects();
      } catch (err) {
        console.error(err);
        UI.toast('Failed to read file', 'error');
      }
    },

    exportCSV() {
      const header = ['deck', 'type', 'front', 'back', 'tags'].join(',');
      const lines = Store.notes.map(n => {
        const deck = Store.getDeckById(n.deckId);
        return [
          Utils.toCSVCell(deck ? deck.name : ''),
          Utils.toCSVCell(n.type),
          Utils.toCSVCell(n.front),
          Utils.toCSVCell(n.back),
          Utils.toCSVCell((n.tags || []).join(' '))
        ].join(',');
      });
      // UTF-8 BOM for clean opening in Apple Numbers & Excel
      Utils.downloadFile('\uFEFF' + [header, ...lines].join('\n'), `flashcards-${Utils.dateKey()}.csv`, 'text/csv;charset=utf-8');
      UI.toast('CSV exported', 'success');
    },

    exportJSON() {
      const notes = Store.notes.map(n => {
        const deck = Store.getDeckById(n.deckId);
        return {
          deck: deck ? deck.name : '',
          type: n.type,
          front: n.front,
          back: n.back,
          tags: n.tags || []
        };
      });
      Utils.downloadFile(JSON.stringify(notes, null, 2), `flashcards-notes-${Utils.dateKey()}.json`);
      UI.toast('JSON exported', 'success');
    },

    async downloadBackup() {
      const payload = {
        app: 'FlashCardsPWA',
        version: 1,
        exportedAt: new Date().toISOString(),
        decks: await DB.getAll('decks'),
        notes: await DB.getAll('notes'),
        cards: await DB.getAll('cards'),
        reviews: await DB.getAll('reviews')
      };
      Utils.downloadFile(JSON.stringify(payload), `flashcards-backup-${Utils.dateKey()}.json`);
      UI.toast('Backup downloaded', 'success');
    },

    async restoreBackup(file) {
      if (!file) return;
      if (!confirm('Your current database will be replaced by the backup file. Continue?')) return;
      try {
        const data = JSON.parse(await file.text());
        if (!Array.isArray(data.decks) || !Array.isArray(data.cards)) {
          throw new Error('Invalid backup format');
        }
        const safeNotes = (data.notes || []).map(n => ({
          ...n,
          front: Utils.sanitizeHtml(n.front || ''),
          back: Utils.sanitizeHtml(n.back || '')
        }));
        await Promise.all([
          DB.clear('decks'),
          DB.clear('notes'),
          DB.clear('cards'),
          DB.clear('reviews')
        ]);
        await DB.putMany('decks', data.decks || []);
        await DB.putMany('notes', safeNotes);
        await DB.putMany('cards', data.cards || []);
        await DB.putMany('reviews', data.reviews || []);
        await Store.loadAll();
        BrowserView.selectedIds.clear();
        StudyView.undoStack = [];
        UI.toast('Backup restored successfully', 'success');
        UI.showView('decks');
      } catch (err) {
        console.error(err);
        UI.toast('Failed to restore backup', 'error');
      }
    }
  };

  /* =======================================================
     MODULE 12: PWA (SERVICE WORKER, INSTALL & IOS PNG ICON)
     ======================================================= */
  const PWA = {
    deferredPrompt: null,

    /** Generates a 180x180 PNG apple-touch-icon (open book on blue gradient) */
    generateAppleTouchIcon() {
      try {
        const size = 180;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');

        ctx.scale(size / 512, size / 512);

        // Full-bleed gradient (iOS applies its own rounded mask)
        const bg = ctx.createLinearGradient(0, 0, 512, 512);
        bg.addColorStop(0, '#60a5fa');
        bg.addColorStop(0.5, '#3b82f6');
        bg.addColorStop(1, '#1d4ed8');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, 512, 512);

        // Subtle bottom cover arc
        ctx.strokeStyle = 'rgba(255,255,255,0.45)';
        ctx.lineWidth = 14;
        ctx.lineCap = 'round';
        ctx.stroke(new Path2D('M114 374 C162 366 218 372 256 396 C294 372 350 366 398 374'));

        // Left & right white pages
        ctx.fillStyle = '#ffffff';
        ctx.fill(new Path2D('M248 182 C214 152 154 146 110 154 C100 156 94 164 94 174 L94 334 C94 344 102 352 112 350 C156 342 214 348 248 374 Z'));
        ctx.fill(new Path2D('M264 182 C298 152 358 146 402 154 C412 156 418 164 418 174 L418 334 C418 344 410 352 400 350 C356 342 298 348 264 374 Z'));

        // Bookmark cutout seamlessly matching background gradient
        ctx.fillStyle = bg;
        ctx.fill(new Path2D('M326 146 L368 146 L368 232 L347 215 L326 232 Z'));

        const link = document.getElementById('appleTouchIcon');
        if (link) link.href = canvas.toDataURL('image/png');
      } catch (_) {
        // Fallback silently on older browsers
      }
    },

    init() {
      this.generateAppleTouchIcon();

      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().catch(() => {});
      }

      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('./sw.js').catch(err => {
          console.warn('SW registration failed:', err);
        });
      }

      const installBtn = document.getElementById('btnInstallApp');
      window.addEventListener('beforeinstallprompt', e => {
        e.preventDefault();
        this.deferredPrompt = e;
        installBtn.classList.remove('hidden');
      });

      installBtn.addEventListener('click', async () => {
        if (!this.deferredPrompt) return;
        this.deferredPrompt.prompt();
        await this.deferredPrompt.userChoice;
        this.deferredPrompt = null;
        installBtn.classList.add('hidden');
      });
    }
  };

  /* =======================================================
     INITIALIZATION & EVENT BINDINGS
     ======================================================= */
  function bindEvents() {
    // Navigation
    document.getElementById('btnHome').addEventListener('click', () => UI.showView('decks'));
    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.addEventListener('click', () => UI.showView(btn.dataset.view));
    });
    document.getElementById('btnTheme').addEventListener('click', () => UI.toggleTheme());
    document.getElementById('btnQuickAdd').addEventListener('click', () => NoteEditor.openCreate());

    // Close modals
    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.addEventListener('click', () => UI.closeModal(btn.dataset.close));
    });
    document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
      backdrop.addEventListener('click', e => {
        if (e.target === backdrop) backdrop.classList.add('hidden');
      });
    });

    // Decks
    document.getElementById('btnNewDeck').addEventListener('click', () => DecksView.openCreateModal());
    document.getElementById('btnNewDeckEmpty').addEventListener('click', () => DecksView.openCreateModal());
    document.getElementById('btnSaveDeck').addEventListener('click', () => DecksView.saveDeck());
    document.getElementById('deckNameInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') DecksView.saveDeck();
    });
    document.getElementById('btnSaveDeckSettings').addEventListener('click', () => DecksView.saveSettings());

    document.getElementById('deckList').addEventListener('click', async e => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const id = btn.dataset.id;
      if (action === 'toggle') {
        const name = btn.dataset.name;
        if (Store.collapsedDecks.has(name)) Store.collapsedDecks.delete(name);
        else Store.collapsedDecks.add(name);
        DecksView.render();
      } else if (action === 'study') {
        StudyView.start(id);
      } else if (action === 'add') {
        NoteEditor.openCreate(id);
      } else if (action === 'settings') {
        DecksView.openSettings(id);
      } else if (action === 'rename') {
        DecksView.openRenameModal(id);
      } else if (action === 'delete') {
        const deck = Store.getDeckById(id);
        if (deck && confirm(`Delete deck "${deck.name}" and all of its cards (including subdecks)?`)) {
          await Store.deleteDeckCascade(id);
          UI.toast('Deck deleted', 'success');
          DecksView.render();
        }
      }
    });

    // Track editor selection across desktop & mobile touch
    ['noteFront', 'noteBack'].forEach(id => {
      const el = document.getElementById(id);
      el.addEventListener('focus', () => { NoteEditor.lastFocusedEditor = el; });
      el.addEventListener('keyup', () => NoteEditor.captureSelection());
      el.addEventListener('mouseup', () => NoteEditor.captureSelection());
      el.addEventListener('touchend', () => NoteEditor.captureSelection());
    });
    document.addEventListener('selectionchange', () => {
      if (!document.getElementById('modalNote').classList.contains('hidden')) {
        NoteEditor.captureSelection();
      }
    });

    // Note editor
    document.getElementById('noteTypeSelect').addEventListener('change', () => NoteEditor.updateLabels());
    document.getElementById('btnSaveNote').addEventListener('click', () => NoteEditor.save(false));
    document.getElementById('btnSaveNoteAddAnother').addEventListener('click', () => NoteEditor.save(true));
    document.getElementById('btnInsertCloze').addEventListener('mousedown', e => e.preventDefault());
    document.getElementById('btnInsertCloze').addEventListener('click', () => NoteEditor.insertCloze());
    document.getElementById('rteImageInput').addEventListener('change', e => {
      NoteEditor.insertImage(e.target.files[0]);
      e.target.value = '';
    });
    document.querySelectorAll('.rte-btn[data-cmd]').forEach(btn => {
      btn.addEventListener('mousedown', e => e.preventDefault());
      btn.addEventListener('click', () => {
        NoteEditor.restoreSelection();
        document.execCommand(btn.dataset.cmd, false, null);
        NoteEditor.captureSelection();
      });
    });

    // Study mode
    document.getElementById('btnStudyBack').addEventListener('click', () => UI.showView('decks'));
    document.getElementById('btnDoneBack').addEventListener('click', () => UI.showView('decks'));
    document.getElementById('btnShowAnswer').addEventListener('click', () => StudyView.showAnswer());
    document.getElementById('btnUndo').addEventListener('click', () => StudyView.undo());
    document.getElementById('btnEditCurrent').addEventListener('click', () => {
      if (StudyView.currentCard) {
        NoteEditor.openEdit(StudyView.currentCard.noteId, () => StudyView.nextCard());
      }
    });
    document.querySelectorAll('.rate-btn').forEach(btn => {
      btn.addEventListener('click', () => StudyView.answer(parseInt(btn.dataset.rating, 10)));
    });

    // Study keyboard shortcuts
    document.addEventListener('keydown', e => {
      if (UI.currentView !== 'study') return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.target.isContentEditable) return;
      if (!document.querySelector('.modal-backdrop:not(.hidden)')) {
        if (e.code === 'Space') {
          e.preventDefault();
          if (!StudyView.showingAnswer) StudyView.showAnswer();
        } else if (StudyView.showingAnswer && ['1', '2', '3', '4'].includes(e.key)) {
          e.preventDefault();
          StudyView.answer(parseInt(e.key, 10));
        } else if (e.key.toLowerCase() === 'z') {
          e.preventDefault();
          StudyView.undo();
        }
      }
    });

    // Browser
    document.getElementById('btnBrowserAdd').addEventListener('click', () => NoteEditor.openCreate());
    document.getElementById('browserSearch').addEventListener('input', () => BrowserView.render());
    document.getElementById('browserDeckFilter').addEventListener('change', () => BrowserView.render());
    document.getElementById('browserStateFilter').addEventListener('change', () => BrowserView.render());
    document.getElementById('browserSelectAll').addEventListener('change', e => {
      document.querySelectorAll('.row-check').forEach(ch => {
        ch.checked = e.target.checked;
        if (e.target.checked) BrowserView.selectedIds.add(ch.dataset.id);
        else BrowserView.selectedIds.delete(ch.dataset.id);
      });
      BrowserView.updateBulkBar();
    });
    document.querySelectorAll('.data-table th.sortable').forEach(th => {
      th.addEventListener('click', () => {
        const f = th.dataset.sort;
        if (BrowserView.sortField === f) BrowserView.sortDir *= -1;
        else {
          BrowserView.sortField = f;
          BrowserView.sortDir = 1;
        }
        BrowserView.render();
      });
    });
    document.getElementById('browserBody').addEventListener('click', async e => {
      if (e.target.classList.contains('row-check')) {
        const id = e.target.dataset.id;
        if (e.target.checked) BrowserView.selectedIds.add(id);
        else BrowserView.selectedIds.delete(id);
        BrowserView.updateBulkBar();
        return;
      }
      const editBtn = e.target.closest('[data-bedit]');
      if (editBtn) {
        NoteEditor.openEdit(editBtn.dataset.bedit, () => BrowserView.render());
        return;
      }
      const delBtn = e.target.closest('[data-bdel]');
      if (delBtn && confirm('Delete this card?')) {
        await Store.deleteCards([delBtn.dataset.bdel]);
        BrowserView.selectedIds.delete(delBtn.dataset.bdel);
        BrowserView.render();
      }
    });
    document.getElementById('btnBulkMove').addEventListener('click', () => BrowserView.bulkMove());
    document.getElementById('btnBulkTag').addEventListener('click', () => BrowserView.bulkAddTag());
    document.getElementById('btnBulkDelete').addEventListener('click', () => BrowserView.bulkDelete());

    // Import / Export
    document.getElementById('btnImportText').addEventListener('click', () => IO.importText());
    document.getElementById('fileImportInput').addEventListener('change', e => {
      IO.importFile(e.target.files[0]);
      e.target.value = '';
    });
    document.getElementById('btnExportCSV').addEventListener('click', () => IO.exportCSV());
    document.getElementById('btnExportJSON').addEventListener('click', () => IO.exportJSON());
    document.getElementById('btnBackupCreate').addEventListener('click', () => IO.downloadBackup());
    document.getElementById('btnBackupRestore').addEventListener('change', e => {
      IO.restoreBackup(e.target.files[0]);
      e.target.value = '';
    });
  }

  async function init() {
    await UI.initTheme();
    await Store.loadAll();
    bindEvents();
    DecksView.render();
    PWA.init();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
