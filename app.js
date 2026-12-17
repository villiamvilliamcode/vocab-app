/* ==========================================================================
   英文小字庫 — Core Application Logic (Zero-Build Vanilla JS)
   ========================================================================== */

(() => {
  "use strict";

  const STORAGE_KEY = "vocab_app_state_v1";
  const SUPABASE_URL = "https://kepgfvdzepwiqcsywdpg.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_9zeVY8XBtzsbmWxDWMM8yg_lHiP2nkz";
  const PAGE_SIZE = 30;

  const supabaseClient =
    window.supabase && typeof window.supabase.createClient === "function"
      ? window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY)
      : null;

  // =========================================================================
  // 1. State Management & Persistence
  // =========================================================================
  const state = {
    words: [],
    accent: "uk", // "us" | "uk"
    autoMaster: true,
    dailyStats: {
      date: new Date().toISOString().slice(0, 10),
      count: 0,
    },
    filters: {
      search: "",
      status: "all", // "all" | "learning" | "mastered" | "wrong" | "pinned"
      sort: "newest", // "newest" | "review" | "az" | "za" | "shuffle" | "custom"
      topic: "all",
      pos: "all",
    },
    pinnedIds: [],
    customOrder: [],
    overridesById: {},
    shuffleRank: new Map(),
    visibleLimit: PAGE_SIZE,
    expandedIds: new Set(),
    libraryFiltersOpen: false,
    auth: {
      user: null,
      displayName: "",
      mode: "signin", // "signin" | "signup" | "reset"
      inRecovery: false,
      syncStatus: "offline", // "offline" | "syncing" | "synced" | "error"
      lastSyncedAt: null,
    },
    quiz: {
      mode: "mcq", // "mcq" | "cloze" | "typing"
      currentWord: null,
      options: [],
      answered: false,
      selectedId: null,
      typingCorrect: false,
      hintLevel: 0,
      justAutoMastered: false,
      sessionCorrect: 0,
      sessionTotal: 0,
      recentIds: [],
      filters: {
        topic: "all",
        pos: "all",
        excludeMastered: false,
        prioritizeReview: true,
      },
      filtersOpen: false,
    },
  };

  function loadSavedState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function buildStatePayload() {
    const progressById = {};
    const customWords = [];

    for (const w of state.words) {
      if (w.isCustom) {
        customWords.push(w);
      } else if (w.mastered || w.correctCount > 0 || w.wrongCount > 0 || w.lastWrongAt) {
        progressById[w.id] = {
          mastered: !!w.mastered,
          correctCount: w.correctCount || 0,
          wrongCount: w.wrongCount || 0,
          lastWrongAt: w.lastWrongAt || 0,
        };
      }
    }

    return {
      version: 1,
      accent: state.accent,
      autoMaster: state.autoMaster,
      excludeMastered: state.quiz.filters.excludeMastered,
      prioritizeReview: state.quiz.filters.prioritizeReview,
      sort: state.filters.sort,
      pinnedIds: state.pinnedIds,
      customOrder: state.customOrder,
      overridesById: state.overridesById,
      dailyStats: state.dailyStats,
      progressById,
      customWords,
    };
  }

  function saveState(options = {}) {
    const payload = buildStatePayload();

    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (err) {
      console.warn("Unable to persist state to localStorage:", err);
    }

    if (!options.skipCloud && state.auth.user) {
      scheduleCloudSync();
    }
  }

  function initWords() {
    const baseData = Array.isArray(window.INITIAL_VOCAB_DATA)
      ? window.INITIAL_VOCAB_DATA
      : [];
    const saved = loadSavedState();

    if (saved && (saved.accent === "us" || saved.accent === "uk")) {
      state.accent = saved.accent;
    }
    if (saved && typeof saved.autoMaster === "boolean") {
      state.autoMaster = saved.autoMaster;
    }
    if (saved && typeof saved.excludeMastered === "boolean") {
      state.quiz.filters.excludeMastered = saved.excludeMastered;
    }
    if (saved && typeof saved.prioritizeReview === "boolean") {
      state.quiz.filters.prioritizeReview = saved.prioritizeReview;
    }
    const validSorts = ["newest", "review", "az", "za", "shuffle", "custom"];
    if (saved && validSorts.includes(saved.sort)) {
      state.filters.sort = saved.sort;
    }
    state.pinnedIds = Array.isArray(saved && saved.pinnedIds)
      ? saved.pinnedIds.filter((id) => typeof id === "string")
      : [];
    state.customOrder = Array.isArray(saved && saved.customOrder)
      ? saved.customOrder.filter((id) => typeof id === "string")
      : [];
    state.overridesById =
      saved && saved.overridesById && typeof saved.overridesById === "object"
        ? saved.overridesById
        : {};
    const todayStr = new Date().toISOString().slice(0, 10);
    if (saved && saved.dailyStats && saved.dailyStats.date === todayStr) {
      state.dailyStats = { date: todayStr, count: saved.dailyStats.count || 0 };
    } else {
      state.dailyStats = { date: todayStr, count: 0 };
    }

    const progressMap = (saved && saved.progressById) || {};
    const customWords = Array.isArray(saved && saved.customWords)
      ? saved.customWords
      : [];

    const hydratedBase = baseData.map((item) => {
      const p = progressMap[item.id] || {};
      const o = state.overridesById[item.id] || {};
      return {
        ...item,
        ...o,
        id: item.id,
        isCustom: false,
        mastered: !!p.mastered,
        correctCount: p.correctCount || 0,
        wrongCount: p.wrongCount || 0,
        lastWrongAt: p.lastWrongAt || 0,
      };
    });

    const hydratedCustom = customWords.map((item) => {
      const resolvedTopic =
        !item.topic || item.topic === "自訂詞彙"
          ? inferEstablishedTopic(
              item.term || "",
              item.meaningEn || "",
              item.meaningZh || "",
              item.exampleEn || ""
            )
          : item.topic;
      return {
        ...item,
        topic: resolvedTopic,
        topicEn: resolvedTopic,
        mastered: !!item.mastered,
        correctCount: item.correctCount || 0,
        wrongCount: item.wrongCount || 0,
        isCustom: true,
      };
    });

    state.words = [...hydratedCustom, ...hydratedBase];
  }

  // =========================================================================
  // 2. DOM References
  // =========================================================================
  const dom = {
    // Header & Hero
    btnBackTop: document.getElementById("btn-back-top"),
    btnOpenSettings: document.getElementById("btn-open-settings"),
    accentButtons: document.querySelectorAll("[data-accent]"),
    dailyQuizPill: document.getElementById("daily-quiz-pill"),
    btnOpenAuth: document.getElementById("btn-open-auth"),
    accountPillLabel: document.getElementById("account-pill-label"),
    statTotal: document.getElementById("stat-total"),
    statMastered: document.getElementById("stat-mastered"),
    statAccuracy: document.getElementById("stat-accuracy"),

    // Tabs
    tabLibrary: document.getElementById("tab-library"),
    tabAdd: document.getElementById("tab-add"),
    tabQuiz: document.getElementById("tab-quiz"),

    // Library
    searchInput: document.getElementById("search-input"),
    statusBar: document.getElementById("status-bar"),
    btnToggleLibraryFilters: document.getElementById("btn-toggle-library-filters"),
    libraryFilterLabel: document.getElementById("library-filter-label"),
    libraryFilterChevron: document.getElementById("library-filter-chevron"),
    btnResetLibraryFilters: document.getElementById("btn-reset-library-filters"),
    libraryFilterPanel: document.getElementById("library-filter-panel"),
    sortBar: document.getElementById("sort-bar"),
    btnSortAlpha: document.getElementById("btn-sort-alpha"),
    topicPills: document.getElementById("topic-pills"),
    posPills: document.getElementById("pos-pills"),
    resultsMeta: document.getElementById("results-meta"),
    vocabList: document.getElementById("vocab-list"),
    btnLoadMore: document.getElementById("btn-load-more"),

    // Add Word
    addForm: document.getElementById("add-word-form"),
    inputTerm: document.getElementById("input-term"),
    btnLookupDict: document.getElementById("btn-lookup-dict"),
    duplicateWarningBox: document.getElementById("duplicate-warning-box"),
    inputIpa: document.getElementById("input-ipa"),
    inputMeaningZh: document.getElementById("input-meaning-zh"),
    inputMeaningEn: document.getElementById("input-meaning-en"),
    inputTopic: document.getElementById("input-topic"),
    topicSuggestions: document.getElementById("topic-suggestions"),
    inputPos: document.getElementById("input-pos"),
    inputExampleEn: document.getElementById("input-example-en"),
    inputTip: document.getElementById("input-tip"),
    inputBatchPaste: document.getElementById("input-batch-paste"),
    btnBatchImport: document.getElementById("btn-batch-import"),
    btnBatchCancel: document.getElementById("btn-batch-cancel"),
    batchSummaryBox: document.getElementById("batch-summary-box"),

    // Quiz
    quizModeBar: document.getElementById("quiz-mode-bar"),
    btnToggleQuizFilters: document.getElementById("btn-toggle-quiz-filters"),
    quizFilterChevron: document.getElementById("quiz-filter-chevron"),
    quizFilterPanel: document.getElementById("quiz-filter-panel"),
    toggleExcludeMastered: document.getElementById("toggle-exclude-mastered"),
    togglePrioritizeReview: document.getElementById("toggle-prioritize-review"),
    quizTopicPills: document.getElementById("quiz-topic-pills"),
    quizPosPills: document.getElementById("quiz-pos-pills"),
    quizPoolLabel: document.getElementById("quiz-pool-label"),
    quizSessionScore: document.getElementById("quiz-session-score"),
    quizBadges: document.getElementById("quiz-badges"),
    quizPromptWord: document.getElementById("quiz-prompt-word"),
    quizPromptHint: document.getElementById("quiz-prompt-hint"),
    quizOptions: document.getElementById("quiz-options"),
    quizTypingWrap: document.getElementById("quiz-typing-wrap"),
    quizTypingHintText: document.getElementById("quiz-typing-hint-text"),
    quizTypingInput: document.getElementById("quiz-typing-input"),
    btnTypingHint: document.getElementById("btn-typing-hint"),
    btnTypingSubmit: document.getElementById("btn-typing-submit"),
    quizFeedback: document.getElementById("quiz-feedback"),
    quizNextDock: document.getElementById("quiz-next-dock"),
    btnQuizNext: document.getElementById("btn-quiz-next"),

    // Settings Modal
    pwaInstallSection: document.getElementById("pwa-install-section"),
    pwaInstallHint: document.getElementById("pwa-install-hint"),
    btnPwaInstall: document.getElementById("btn-pwa-install"),
    settingsModal: document.getElementById("settings-modal"),
    btnCloseSettings: document.getElementById("btn-close-settings"),
    toggleAutoMaster: document.getElementById("toggle-auto-master"),
    btnExportJson: document.getElementById("btn-export-json"),
    importJsonInput: document.getElementById("import-json-input"),
    btnResetProgress: document.getElementById("btn-reset-progress"),

    // Auth Modal
    authModal: document.getElementById("auth-modal"),
    btnCloseAuth: document.getElementById("btn-close-auth"),
    authSignedOutView: document.getElementById("auth-signed-out-view"),
    authRecoveryView: document.getElementById("auth-recovery-view"),
    authSignedInView: document.getElementById("auth-signed-in-view"),
    btnAuthModeSignIn: document.getElementById("btn-auth-mode-signin"),
    btnAuthModeSignUp: document.getElementById("btn-auth-mode-signup"),
    authForm: document.getElementById("auth-form"),
    authDisplayNameField: document.getElementById("auth-display-name-field"),
    authPasswordField: document.getElementById("auth-password-field"),
    inputAuthName: document.getElementById("input-auth-name"),
    inputAuthEmail: document.getElementById("input-auth-email"),
    inputAuthPassword: document.getElementById("input-auth-password"),
    btnForgotPassword: document.getElementById("btn-forgot-password"),
    btnBackToSignIn: document.getElementById("btn-back-to-signin"),
    authMessage: document.getElementById("auth-message"),
    btnAuthSubmit: document.getElementById("btn-auth-submit"),
    inputNewPassword: document.getElementById("input-new-password"),
    inputConfirmPassword: document.getElementById("input-confirm-password"),
    authRecoveryMessage: document.getElementById("auth-recovery-message"),
    btnUpdatePassword: document.getElementById("btn-update-password"),
    profileDisplayName: document.getElementById("profile-display-name"),
    profileEmail: document.getElementById("profile-email"),
    profileSyncStatus: document.getElementById("profile-sync-status"),
    btnSyncNow: document.getElementById("btn-sync-now"),
    btnSignOut: document.getElementById("btn-sign-out"),

    // Toast
    toast: document.getElementById("toast"),
  };

  // =========================================================================
  // 3. Utilities
  // =========================================================================
  function escapeHtml(str) {
    if (!str) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  let toastTimer = null;
  function showToast(message) {
    dom.toast.textContent = message;
    dom.toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      dom.toast.classList.remove("is-visible");
    }, 2400);
  }

  function switchTab(tabName) {
    if (tabName === "library") dom.tabLibrary.checked = true;
    if (tabName === "add") dom.tabAdd.checked = true;
    if (tabName === "quiz") {
      dom.tabQuiz.checked = true;
      if (!state.quiz.currentWord) {
        loadNextQuizQuestion();
      } else {
        updateQuizPoolLabel();
      }
    }
  }

  // =========================================================================
  // 4. Built-in Pronunciation (Web Speech API)
  // =========================================================================
  let cachedVoices = [];
  function loadVoices() {
    if (!("speechSynthesis" in window)) return;
    cachedVoices = window.speechSynthesis.getVoices() || [];
  }

  if ("speechSynthesis" in window) {
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;
  }

  function speakTerm(term, triggerBtn) {
    if (!("speechSynthesis" in window)) {
      showToast("你的瀏覽器不支援內建語音播放");
      return;
    }

    // Clean parenthetical hints for more natural pronunciation
    const cleanText = term.replace(/\s*\([^)]*\)/g, "").trim();
    const targetLang = state.accent === "us" ? "en-US" : "en-GB";

    window.speechSynthesis.cancel();
    document
      .querySelectorAll(".btn-audio.is-speaking")
      .forEach((el) => el.classList.remove("is-speaking"));

    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.lang = targetLang;
    utterance.rate = 0.95;

    if (!cachedVoices.length) loadVoices();
    const exactVoice =
      cachedVoices.find(
        (v) => v.lang.toLowerCase() === targetLang.toLowerCase() && v.localService
      ) ||
      cachedVoices.find(
        (v) => v.lang.toLowerCase() === targetLang.toLowerCase()
      ) ||
      cachedVoices.find((v) =>
        v.lang.toLowerCase().startsWith(targetLang.toLowerCase().slice(0, 2))
      );

    if (exactVoice) {
      utterance.voice = exactVoice;
    }

    if (triggerBtn) {
      triggerBtn.classList.add("is-speaking");
      utterance.onend = () => triggerBtn.classList.remove("is-speaking");
      utterance.onerror = () => triggerBtn.classList.remove("is-speaking");
    }

    window.speechSynthesis.speak(utterance);
  }

  // =========================================================================
  // 5. Hero Stats & Accent Toggle Rendering
  // =========================================================================
  function renderHero() {
    const total = state.words.length;
    const mastered = state.words.filter((w) => w.mastered).length;
    let totalCorrect = 0;
    let totalWrong = 0;

    for (const w of state.words) {
      totalCorrect += w.correctCount || 0;
      totalWrong += w.wrongCount || 0;
    }

    const totalAttempts = totalCorrect + totalWrong;
    const accuracyText =
      totalAttempts > 0
        ? `${Math.round((totalCorrect / totalAttempts) * 100)}%`
        : "—";

    dom.statTotal.textContent = String(total);
    dom.statMastered.textContent = String(mastered);
    dom.statAccuracy.textContent = accuracyText;
    dom.dailyQuizPill.textContent = `今日已測驗 ${state.dailyStats.count} 題`;

    dom.accentButtons.forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.accent === state.accent);
    });
  }

  // =========================================================================
  // 6. Library Filtering, Dynamic Pills & Card Rendering
  // =========================================================================
  function ensureShuffleRank() {
    if (state.shuffleRank.size === state.words.length) return;
    regenerateShuffleRank();
  }

  function regenerateShuffleRank() {
    const ids = shuffleArray(state.words.map((w) => w.id));
    state.shuffleRank = new Map(ids.map((id, idx) => [id, idx]));
  }

  function ensureCustomOrder() {
    const existing = new Set(state.customOrder);
    const allIds = state.words.map((w) => w.id);
    const validSet = new Set(allIds);
    // Prune deleted IDs and append any newly added words
    const cleaned = state.customOrder.filter((id) => validSet.has(id));
    const missing = allIds.filter((id) => !existing.has(id));
    state.customOrder = [...missing, ...cleaned];
  }

  const SINGLE_WORD_FILTER = "__single__";

  function matchesPosFilter(word, posFilter) {
    if (posFilter === "all") return true;
    if (posFilter === SINGLE_WORD_FILTER) {
      return (word.wordType || "單字") === "單字";
    }
    return word.pos === posFilter;
  }

  function getFilteredWords() {
    const { search, status, sort, topic, pos } = state.filters;
    const q = search.trim().toLowerCase();
    const pinnedSet = new Set(state.pinnedIds);

    const filtered = state.words.filter((w) => {
      if (status === "learning" && w.mastered) return false;
      if (status === "mastered" && !w.mastered) return false;
      if (status === "wrong" && (w.wrongCount || 0) === 0) return false;
      if (status === "pinned" && !pinnedSet.has(w.id)) return false;
      if (topic !== "all" && w.topic !== topic) return false;
      if (!matchesPosFilter(w, pos)) return false;

      if (q) {
        const haystack = [
          w.term,
          w.meaningZh,
          w.meaningEn,
          w.topic,
          w.topicEn,
          w.pos,
          w.tip,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      return true;
    });

    if (sort === "custom") {
      ensureCustomOrder();
      const orderMap = new Map(state.customOrder.map((id, idx) => [id, idx]));
      filtered.sort((a, b) => (orderMap.get(a.id) ?? 999999) - (orderMap.get(b.id) ?? 999999));
      return filtered;
    }

    if (sort === "shuffle") {
      ensureShuffleRank();
    }

    const pinIndexMap = new Map(state.pinnedIds.map((id, idx) => [id, idx]));

    filtered.sort((a, b) => {
      // Pinned focus words float to the top in non-custom sort modes
      const aPinned = pinIndexMap.has(a.id);
      const bPinned = pinIndexMap.has(b.id);
      if (aPinned !== bPinned) return aPinned ? -1 : 1;
      if (aPinned && bPinned) return pinIndexMap.get(a.id) - pinIndexMap.get(b.id);

      if (sort === "az") {
        return a.term.localeCompare(b.term, "en", { sensitivity: "base" });
      }
      if (sort === "za") {
        return b.term.localeCompare(a.term, "en", { sensitivity: "base" });
      }
      if (sort === "review") {
        const getReviewTier = (w) => {
          if (w.mastered) return 3;
          if ((w.wrongCount || 0) > 0) return 0;
          if ((w.correctCount || 0) === 0) return 1;
          return 2;
        };
        const aTier = getReviewTier(a);
        const bTier = getReviewTier(b);
        if (aTier !== bTier) return aTier - bTier;

        if (aTier === 0) {
          const aTotal = (a.correctCount || 0) + (a.wrongCount || 0);
          const bTotal = (b.correctCount || 0) + (b.wrongCount || 0);
          const aAcc = aTotal > 0 ? (a.correctCount || 0) / aTotal : 0;
          const bAcc = bTotal > 0 ? (b.correctCount || 0) / bTotal : 0;
          if (aAcc !== bAcc) return aAcc - bAcc; // lower accuracy first
          if ((b.wrongCount || 0) !== (a.wrongCount || 0)) {
            return (b.wrongCount || 0) - (a.wrongCount || 0); // more misses first
          }
          if ((b.lastWrongAt || 0) !== (a.lastWrongAt || 0)) {
            return (b.lastWrongAt || 0) - (a.lastWrongAt || 0); // most recently missed first
          }
        } else if (aTier === 2) {
          if ((a.correctCount || 0) !== (b.correctCount || 0)) {
            return (a.correctCount || 0) - (b.correctCount || 0); // fewer correct answers first
          }
        }
        return a.term.localeCompare(b.term, "en", { sensitivity: "base" });
      }
      if (sort === "shuffle") {
        return (state.shuffleRank.get(a.id) ?? 0) - (state.shuffleRank.get(b.id) ?? 0);
      }
      return (b.createdAt || 0) - (a.createdAt || 0);
    });

    return filtered;
  }

  function renderFilterPills() {
    // Topic counts across all words
    const topicCounts = new Map();
    const posCounts = new Map();

    for (const w of state.words) {
      topicCounts.set(w.topic, (topicCounts.get(w.topic) || 0) + 1);
      posCounts.set(w.pos, (posCounts.get(w.pos) || 0) + 1);
    }

    // Render topic pills
    const topicHtml = [
      `<button type="button" class="filter-pill ${
        state.filters.topic === "all" ? "is-active" : ""
      }" data-topic="all">全部類別</button>`,
      ...Array.from(topicCounts.entries()).map(
        ([topic, count]) =>
          `<button type="button" class="filter-pill ${
            state.filters.topic === topic ? "is-active" : ""
          }" data-topic="${escapeHtml(topic)}"><span>${escapeHtml(
            topic
          )}</span><span class="pill-count">${count}</span></button>`
      ),
    ].join("");
    dom.topicPills.innerHTML = topicHtml;

    // Populate Add-Word topic datalist
    dom.topicSuggestions.innerHTML = Array.from(topicCounts.keys())
      .map((t) => `<option value="${escapeHtml(t)}"></option>`)
      .join("");

    // Render POS pills (including 單字 aggregate option)
    const singleWordCount = state.words.filter(
      (w) => (w.wordType || "單字") === "單字"
    ).length;

    const posHtml = [
      `<button type="button" class="filter-pill ${
        state.filters.pos === "all" ? "is-active" : ""
      }" data-pos="all">全部詞性</button>`,
      `<button type="button" class="filter-pill ${
        state.filters.pos === SINGLE_WORD_FILTER ? "is-active" : ""
      }" data-pos="${SINGLE_WORD_FILTER}"><span>單字</span><span class="pill-count">${singleWordCount}</span></button>`,
      ...Array.from(posCounts.entries()).map(
        ([pos, count]) =>
          `<button type="button" class="filter-pill ${
            state.filters.pos === pos ? "is-active" : ""
          }" data-pos="${escapeHtml(pos)}"><span>${escapeHtml(
            pos
          )}</span><span class="pill-count">${count}</span></button>`
      ),
    ].join("");
    dom.posPills.innerHTML = posHtml;

    // Update status pills (with live counts) & sort active states
    const wrongCountTotal = state.words.filter((w) => (w.wrongCount || 0) > 0).length;
    const masteredCountTotal = state.words.filter((w) => w.mastered).length;
    const pinnedCountTotal = state.pinnedIds.length;
    const statusLabels = {
      all: "全部",
      learning: "學習中",
      mastered: `已掌握 <span class="pill-count">${masteredCountTotal}</span>`,
      wrong: `答錯過 <span class="pill-count">${wrongCountTotal}</span>`,
      pinned: `已置頂 <span class="pill-count">${pinnedCountTotal}</span>`,
    };

    dom.statusBar.querySelectorAll("[data-status]").forEach((btn) => {
      const key = btn.dataset.status;
      if (statusLabels[key]) btn.innerHTML = statusLabels[key];
      btn.classList.toggle("is-active", key === state.filters.status);
    });
    const isAlpha = state.filters.sort === "az" || state.filters.sort === "za";
    dom.btnSortAlpha.textContent = state.filters.sort === "za" ? "Z–A" : "A–Z";
    dom.sortBar.querySelectorAll("[data-sort]").forEach((btn) => {
      const sortKey = btn.dataset.sort;
      const active =
        sortKey === "az" ? isAlpha : sortKey === state.filters.sort;
      btn.classList.toggle("is-active", active);
    });

    updateLibraryFilterSummary();
    renderQuizFilterPills();
  }

  function updateLibraryFilterSummary() {
    const sortNames = {
      newest: "最新",
      review: "最需複習",
      az: "A–Z",
      za: "Z–A",
      shuffle: "隨機",
      custom: "自訂",
    };
    const parts = [`排序：${sortNames[state.filters.sort] || "最新"}`];
    if (state.filters.topic !== "all") {
      parts.push(state.filters.topic);
    }
    if (state.filters.pos !== "all") {
      parts.push(state.filters.pos === SINGLE_WORD_FILTER ? "單字" : state.filters.pos);
    }
    if (parts.length === 1) {
      parts.push("篩選");
    }
    if (dom.libraryFilterLabel) {
      dom.libraryFilterLabel.textContent = parts.join(" · ");
    }

    const hasActiveFilter =
      state.filters.topic !== "all" ||
      state.filters.pos !== "all" ||
      state.filters.status !== "all" ||
      state.filters.sort !== "newest" ||
      state.filters.search.trim() !== "";
    if (dom.btnResetLibraryFilters) {
      dom.btnResetLibraryFilters.hidden = !hasActiveFilter;
    }
  }

  const TYPING_EXCLUDED_POS = new Set(["名詞片語", "片語"]);

  function isExcludedInTyping(word) {
    return TYPING_EXCLUDED_POS.has(word.pos) || word.wordType === "片語";
  }

  function renderQuizFilterPills() {
    const {
      topic: activeTopic,
      pos: activePos,
      excludeMastered,
      prioritizeReview,
    } = state.quiz.filters;
    const isTypingMode = state.quiz.mode === "typing";
    dom.toggleExcludeMastered.checked = excludeMastered;
    if (dom.togglePrioritizeReview) {
      dom.togglePrioritizeReview.checked = prioritizeReview;
    }

    // Collect canonical ordered keys from all words
    const allTopics = [];
    const allPos = [];
    const topicSet = new Set();
    const posSet = new Set();

    for (const w of state.words) {
      if (!topicSet.has(w.topic)) {
        topicSet.add(w.topic);
        allTopics.push(w.topic);
      }
      if (!posSet.has(w.pos)) {
        posSet.add(w.pos);
        allPos.push(w.pos);
      }
    }

    // Count matching words per topic (respecting activePos, excludeMastered & typing exclusion)
    const topicCounts = new Map(allTopics.map((t) => [t, 0]));
    const posCounts = new Map(allPos.map((p) => [p, 0]));
    let singleCount = 0;

    for (const w of state.words) {
      if (excludeMastered && w.mastered) continue;
      if (isTypingMode && isExcludedInTyping(w)) continue;
      if (matchesPosFilter(w, activePos)) {
        topicCounts.set(w.topic, (topicCounts.get(w.topic) || 0) + 1);
      }
      if (activeTopic === "all" || w.topic === activeTopic) {
        posCounts.set(w.pos, (posCounts.get(w.pos) || 0) + 1);
        if ((w.wordType || "單字") === "單字") {
          singleCount += 1;
        }
      }
    }

    dom.quizTopicPills.innerHTML = [
      `<button type="button" class="filter-pill ${
        activeTopic === "all" ? "is-active" : ""
      }" data-quiz-topic="all">全部類別</button>`,
      ...allTopics.map((t) => {
        const count = topicCounts.get(t) || 0;
        return `<button type="button" class="filter-pill ${
          activeTopic === t ? "is-active" : ""
        }" data-quiz-topic="${escapeHtml(t)}"><span>${escapeHtml(
          t
        )}</span><span class="pill-count">${count}</span></button>`;
      }),
    ].join("");

    dom.quizPosPills.innerHTML = [
      `<button type="button" class="filter-pill ${
        activePos === "all" ? "is-active" : ""
      }" data-quiz-pos="all">全部詞性</button>`,
      `<button type="button" class="filter-pill ${
        activePos === SINGLE_WORD_FILTER ? "is-active" : ""
      }" data-quiz-pos="${SINGLE_WORD_FILTER}"><span>單字</span><span class="pill-count">${singleCount}</span></button>`,
      ...allPos.map((p) => {
        const disabledInTyping = isTypingMode && TYPING_EXCLUDED_POS.has(p);
        const count = disabledInTyping ? 0 : posCounts.get(p) || 0;
        return `<button type="button" class="filter-pill ${
          !disabledInTyping && activePos === p ? "is-active" : ""
        } ${disabledInTyping ? "is-disabled" : ""}" data-quiz-pos="${escapeHtml(
          p
        )}" ${disabledInTyping ? 'disabled title="拼字回憶不適用"' : ""}><span>${escapeHtml(
          p
        )}</span><span class="pill-count">${disabledInTyping ? "已停用" : count}</span></button>`;
      }),
    ].join("");
  }

  function renderVocabCard(w, indexInList, totalInList) {
    const isExpanded = state.expandedIds.has(w.id);
    const isPinned = state.pinnedIds.includes(w.id);
    const isCustomSort = state.filters.sort === "custom";
    const hasDetails = Boolean(w.meaningEn || w.exampleEn || w.tip);
    const ipaHtml = w.ipa
      ? `<span class="vocab-ipa">${escapeHtml(w.ipa)}</span>`
      : "";

    const masteryIcon = w.mastered
      ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><polyline points="8.5 12.5 11 15 15.5 9.5"></polyline></svg>`
      : `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8"></circle></svg>`;

    const pinIcon = `<svg width="15" height="15" viewBox="0 0 24 24" fill="${
      isPinned ? "currentColor" : "none"
    }" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"></path><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"></path></svg>`;

    const detailsHtml = hasDetails
      ? `<div class="vocab-example-box" ${isExpanded ? "" : "hidden"}>
          ${
            w.meaningEn
              ? `<p class="example-gloss">${escapeHtml(w.meaningEn)}</p>`
              : ""
          }
          ${
            w.exampleEn
              ? `<p class="example-en">${escapeHtml(w.exampleEn)}</p>`
              : ""
          }
          ${
            w.exampleZh
              ? `<p class="example-zh">${escapeHtml(w.exampleZh)}</p>`
              : ""
          }
          ${
            w.tip
              ? `<p class="example-tip"><strong>Tip:</strong> ${escapeHtml(
                  w.tip
                )}</p>`
              : ""
          }
        </div>`
      : "";

    const expandTriggerHtml = hasDetails
      ? `<button type="button" class="vocab-expand-trigger" data-action="toggle-expand" data-id="${escapeHtml(
          w.id
        )}">
          <span>${isExpanded ? "收起用法同例句" : "用法同例句"}</span>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            ${
              isExpanded
                ? '<polyline points="18 15 12 9 6 15"></polyline>'
                : '<polyline points="6 9 12 15 18 9"></polyline>'
            }
          </svg>
        </button>`
      : "<span></span>";

    const reorderHtml = isCustomSort
      ? `<span class="reorder-controls">
          <button type="button" class="btn-reorder" data-action="move-up" data-id="${escapeHtml(
            w.id
          )}" aria-label="向上移動" ${indexInList === 0 ? "disabled" : ""}>↑</button>
          <button type="button" class="btn-reorder" data-action="move-down" data-id="${escapeHtml(
            w.id
          )}" aria-label="向下移動" ${
          indexInList >= totalInList - 1 ? "disabled" : ""
        }>↓</button>
        </span>`
      : "";

    const deleteBtnHtml = w.isCustom
      ? `<button type="button" class="btn-delete-word" data-action="delete-word" data-id="${escapeHtml(
          w.id
        )}">刪除</button>`
      : "";

    return `
      <article class="vocab-card ${isPinned ? "is-pinned" : ""}" data-word-id="${escapeHtml(
      w.id
    )}">
        <div class="vocab-card-main">
          <div class="vocab-content">
            <div class="vocab-word-row">
              <h2 class="vocab-word">${escapeHtml(w.term)}</h2>
              ${ipaHtml}
            </div>
            <p class="vocab-meaning">${escapeHtml(w.meaningZh)}</p>
            <div class="vocab-badges">
              <span class="badge badge-pos">${escapeHtml(w.pos)}</span>
              <span class="badge badge-topic">${escapeHtml(w.topic)}</span>
              <span class="badge badge-type">${escapeHtml(w.wordType || "單字")}</span>
            </div>
            <span class="quiz-record-pill">Quiz 答啱 ${w.correctCount || 0} · 答錯 ${
      w.wrongCount || 0
    }</span>
          </div>

          <div class="vocab-actions">
            <button type="button" class="btn-audio" data-action="speak" data-id="${escapeHtml(
              w.id
            )}" aria-label="播放發音">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
              </svg>
            </button>
            <button type="button" class="btn-mastery ${
              w.mastered ? "is-mastered" : ""
            }" data-action="toggle-mastery" data-id="${escapeHtml(
      w.id
    )}" aria-label="${w.mastered ? "取消已掌握" : "標記已掌握"}">
              ${masteryIcon}
            </button>
            <button type="button" class="btn-pin ${
              isPinned ? "is-pinned" : ""
            }" data-action="toggle-pin" data-id="${escapeHtml(
      w.id
    )}" aria-label="${isPinned ? "取消置頂" : "置頂此詞彙"}" title="${
      isPinned ? "取消置頂" : "置頂"
    }">
              ${pinIcon}
            </button>
          </div>
        </div>

        <div class="vocab-card-footer">
          ${expandTriggerHtml}
          <span class="vocab-footer-right">
            ${reorderHtml}
            ${deleteBtnHtml}
          </span>
        </div>
        ${detailsHtml}
      </article>
    `;
  }

  function renderLibrary() {
    const filtered = getFilteredWords();
    const totalWords = state.words.length;
    const shown = filtered.slice(0, state.visibleLimit);

    dom.resultsMeta.textContent = `顯示 ${filtered.length} / ${totalWords} 個詞彙`;

    if (filtered.length === 0) {
      dom.vocabList.innerHTML = `
        <div class="empty-state">
          <p class="empty-state-title">找不到符合條件的詞彙</p>
          <p>試試清除搜尋關鍵字或切換其他篩選條件。</p>
        </div>
      `;
      dom.btnLoadMore.hidden = true;
      return;
    }

    dom.vocabList.innerHTML = shown
      .map((w, idx) => renderVocabCard(w, idx, filtered.length))
      .join("");

    if (filtered.length > state.visibleLimit) {
      const remaining = filtered.length - state.visibleLimit;
      dom.btnLoadMore.textContent = `載入更多詞彙（尚餘 ${remaining} 個）`;
      dom.btnLoadMore.hidden = false;
    } else {
      dom.btnLoadMore.hidden = true;
    }
  }

  // =========================================================================
  // 7. Interactive Quiz Engine
  // =========================================================================
  function getQuizPool() {
    const { topic, pos, excludeMastered } = state.quiz.filters;
    const isTypingMode = state.quiz.mode === "typing";
    return state.words.filter((w) => {
      if (excludeMastered && w.mastered) return false;
      if (isTypingMode && isExcludedInTyping(w)) return false;
      if (topic !== "all" && w.topic !== topic) return false;
      if (!matchesPosFilter(w, pos)) return false;
      return true;
    });
  }

  function updateQuizPoolLabel() {
    const pool = getQuizPool();
    const { topic, pos, excludeMastered, prioritizeReview } = state.quiz.filters;
    const parts = [];
    if (topic !== "all") parts.push(topic);
    if (pos !== "all") parts.push(pos === SINGLE_WORD_FILTER ? "單字" : pos);
    if (excludeMastered) parts.push("未掌握");
    const scopeName = parts.length > 0 ? parts.join(" · ") : "全部詞彙";
    const reviewCount = pool.filter((w) => !w.mastered && (w.wrongCount || 0) > 0).length;
    const boostSuffix =
      prioritizeReview && reviewCount > 0 ? ` · 加強複習 ${reviewCount}` : "";
    dom.quizPoolLabel.textContent = `範圍：${scopeName} (${pool.length})${boostSuffix}`;
    dom.quizSessionScore.textContent = `本次測驗：${state.quiz.sessionCorrect} / ${state.quiz.sessionTotal}`;
  }

  function weightedSample(items, weightFn) {
    const weights = items.map((w) => Math.max(0.1, weightFn(w)));
    const totalWeight = weights.reduce((sum, x) => sum + x, 0);
    let r = Math.random() * totalWeight;
    for (let i = 0; i < items.length; i++) {
      r -= weights[i];
      if (r <= 0) return items[i];
    }
    return items[items.length - 1];
  }

  function pickWeightedWord(pool) {
    if (pool.length <= 1) return pool[0];

    const pinnedSet = new Set(state.pinnedIds);
    const { prioritizeReview } = state.quiz.filters;

    // Standard balanced mode when review boost is OFF
    if (!prioritizeReview) {
      const recentSet = new Set(state.quiz.recentIds);
      const candidates = pool.filter((w) => !recentSet.has(w.id));
      const source = candidates.length > 0 ? candidates : pool;
      return weightedSample(source, (w) => {
        let weight = w.mastered ? 1 : 4;
        if (!w.mastered && (w.wrongCount || 0) > (w.correctCount || 0)) weight += 2;
        if ((w.freq || 1) >= 2) weight += 1;
        return weight;
      });
    }

    // Stratified Adaptive Review Boost (matches 字庫 -> 最需複習 tiers)
    // Bucket A: unmastered & previously missed (strictly excludes 已掌握)
    // Bucket B: unmastered & never missed yet (partially learned + unseen)
    // Bucket C: mastered (empty when 只測未掌握詞彙 is ON)
    const bucketAAll = pool.filter((w) => !w.mastered && (w.wrongCount || 0) > 0);
    const bucketBAll = pool.filter((w) => !w.mastered && (w.wrongCount || 0) === 0);
    const bucketCAll = pool.filter((w) => w.mastered);

    // Anti-repetition cooldown: never repeat the immediately preceding word when alternatives exist
    const lastId = state.quiz.recentIds[state.quiz.recentIds.length - 1];
    const recentSet = new Set(state.quiz.recentIds);

    // For Bucket A (weak words), use a shorter adaptive cooldown so weak words resurface smoothly without back-to-back repeats
    const cooldownA = Math.min(4, Math.max(1, bucketAAll.length - 1));
    const recentASet = new Set(state.quiz.recentIds.slice(-cooldownA));
    let bucketA = bucketAAll.filter((w) => !recentASet.has(w.id));
    if (bucketA.length === 0 && bucketAAll.length > 0) {
      bucketA = bucketAAll.filter((w) => w.id !== lastId);
    }

    let bucketB = bucketBAll.filter((w) => !recentSet.has(w.id));
    if (bucketB.length === 0 && bucketBAll.length > 0) {
      bucketB = bucketBAll.filter((w) => w.id !== lastId);
    }

    let bucketC = bucketCAll.filter((w) => !recentSet.has(w.id));
    if (bucketC.length === 0 && bucketCAll.length > 0) {
      bucketC = bucketCAll.filter((w) => w.id !== lastId);
    }

    const hasOther = bucketB.length > 0 || bucketC.length > 0;
    const now = Date.now();

    // Target share for Bucket A scales smoothly from 32% (n=1) up to 65% (n>=10)
    if (bucketA.length > 0) {
      const reviewShare = hasOther
        ? Math.min(0.65, 0.28 + 0.04 * Math.min(bucketAAll.length, 9))
        : 1.0;

      if (Math.random() < reviewShare) {
        return weightedSample(bucketA, (w) => {
          const wrongs = w.wrongCount || 0;
          const corrects = w.correctCount || 0;
          const total = wrongs + corrects;
          const acc = total > 0 ? corrects / total : 0;
          const ageMs = w.lastWrongAt ? Math.max(0, now - w.lastWrongAt) : Infinity;
          const recencyBonus =
            ageMs <= 86400000 ? 3 : ageMs <= 7 * 86400000 ? 1.5 : 0;
          const pinBonus = pinnedSet.has(w.id) ? 2 : 0;
          return 4 + wrongs * 3 + (1 - acc) * 6 + recencyBonus + pinBonus;
        });
      }
    }

    // Otherwise draw from Bucket B (92% share) vs Bucket C (8% maintenance share when included)
    if (bucketB.length > 0 && (bucketC.length === 0 || Math.random() < 0.92)) {
      return weightedSample(bucketB, (w) => {
        const corrects = w.correctCount || 0;
        let weight = corrects > 0 ? 6 : 4; // prioritize words already 1–2 hits away from mastery
        if (pinnedSet.has(w.id)) weight += 2;
        if ((w.freq || 1) >= 2) weight += 1;
        return weight;
      });
    }

    if (bucketC.length > 0) {
      return weightedSample(bucketC, () => 1);
    }

    const fallback = pool.filter((w) => w.id !== lastId);
    return fallback.length > 0 ? fallback[0] : pool[0];
  }

  function shuffleArray(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function countTermWords(term) {
    return term
      .replace(/\s*\([^)]*\)/g, "")
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
  }

  function extractMeaningTokens(str) {
    return new Set(
      String(str || "")
        .toLowerCase()
        .replace(/[^a-z\u4e00-\u9fff\s]/g, " ")
        .split(/\s+/)
        .filter((t) => t.length >= 3)
    );
  }

  function extractCjkBigrams(zh) {
    const clean = String(zh || "").replace(/[^\u4e00-\u9fff]/g, "");
    const set = new Set();
    for (let i = 0; i < clean.length - 1; i++) {
      set.add(clean.slice(i, i + 2));
    }
    return set;
  }

  function extractTermWords(term) {
    return term
      .replace(/\s*\([^)]*\)/g, "")
      .toLowerCase()
      .replace(/[^a-z\s-]/g, " ")
      .split(/[\s-]+/)
      .filter((w) => w.length >= 3);
  }

  function pickSmartDistractors(target, activePool) {
    const targetClean = target.term.replace(/\s*\([^)]*\)/g, "").trim();
    const targetLower = targetClean.toLowerCase();
    const targetWordCount = countTermWords(targetClean);
    const targetLen = targetClean.length;
    const targetFirstWord = targetLower.split(/\s+/)[0] || "";
    const targetTermWords = new Set(extractTermWords(targetClean));
    const targetTokens = extractMeaningTokens(`${target.meaningEn} ${target.term}`);
    const targetZhBigrams = extractCjkBigrams(target.meaningZh);
    const activeIds = new Set(activePool.map((w) => w.id));

    const scored = [];
    for (const cand of state.words) {
      if (cand.id === target.id) continue;
      const candClean = cand.term.replace(/\s*\([^)]*\)/g, "").trim();
      const candLower = candClean.toLowerCase();
      if (candLower === targetLower) continue;

      let score = 0;

      // 1. Strict grammatical & structural similarity
      if (cand.pos === target.pos) score += 60;
      if (cand.wordType === target.wordType) score += 25;

      const candWordCount = countTermWords(candClean);
      const wordDiff = Math.abs(targetWordCount - candWordCount);
      score += Math.max(0, 26 - wordDiff * 12);

      const lenDiff = Math.abs(targetLen - candClean.length);
      score += Math.max(0, 14 - lenDiff * 0.9);

      // 2. Shared words inside the English term itself (e.g. "Institutional ..." vs "Institutional ...")
      const candTermWords = extractTermWords(candClean);
      let sharedTermWords = 0;
      for (const w of candTermWords) {
        if (targetTermWords.has(w)) sharedTermWords += 1;
      }
      score += Math.min(45, sharedTermWords * 35);

      // 3. Shared Chinese semantic bigrams (tricky near-synonym distractors!)
      const candZhBigrams = extractCjkBigrams(cand.meaningZh);
      let zhOverlap = 0;
      for (const bg of candZhBigrams) {
        if (targetZhBigrams.has(bg)) zhOverlap += 1;
      }
      score += Math.min(36, zhOverlap * 18);

      // 4. Same topic & active pool preference
      if (cand.topic === target.topic) score += 24;
      if (activeIds.has(cand.id)) score += 8;

      // 5. Phrase starting-word & English definition overlap
      const candFirstWord = candLower.split(/\s+/)[0] || "";
      if (targetWordCount > 1 && candFirstWord && candFirstWord === targetFirstWord) {
        score += 12;
      }

      const candTokens = extractMeaningTokens(`${cand.meaningEn} ${cand.term}`);
      let overlap = 0;
      for (const tok of candTokens) {
        if (targetTokens.has(tok)) overlap += 1;
      }
      score += Math.min(20, overlap * 6);

      // 6. Small jitter so repeated encounters stay fresh
      score += Math.random() * 6;

      scored.push({ word: cand, score });
    }

    scored.sort((a, b) => b.score - a.score);

    // Sample 3 unique distractors from the top 5 hardest candidates
    const topBand = scored.slice(0, Math.min(5, scored.length)).map((item) => item.word);
    return shuffleArray(topBand).slice(0, 3);
  }

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  const IRREGULAR_CLOZE_FORMS = {
    be: "be|am|is|are|was|were|been|being",
    become: "become|becomes|became|becoming",
    begin: "begin|begins|began|begun|beginning",
    break: "break|breaks|broke|broken|breaking",
    bring: "bring|brings|brought|bringing",
    build: "build|builds|built|building",
    buy: "buy|buys|bought|buying",
    catch: "catch|catches|caught|catching",
    choose: "choose|chooses|chose|chosen|choosing",
    come: "come|comes|came|coming",
    cut: "cut|cuts|cutting",
    do: "do|does|did|done|doing",
    draw: "draw|draws|drew|drawn|drawing",
    drive: "drive|drives|drove|driven|driving",
    fall: "fall|falls|fell|fallen|falling",
    feel: "feel|feels|felt|feeling",
    find: "find|finds|found|finding",
    get: "get|gets|got|gotten|getting",
    give: "give|gives|gave|given|giving",
    go: "go|goes|went|gone|going",
    grow: "grow|grows|grew|grown|growing",
    have: "have|has|had|having",
    hold: "hold|holds|held|holding",
    keep: "keep|keeps|kept|keeping",
    know: "know|knows|knew|known|knowing",
    lay: "lay|lays|laid|laying",
    lead: "lead|leads|led|leading",
    leave: "leave|leaves|left|leaving",
    let: "let|lets|letting",
    lose: "lose|loses|lost|losing",
    make: "make|makes|made|making",
    pay: "pay|pays|paid|paying",
    put: "put|puts|putting",
    rise: "rise|rises|rose|risen|rising",
    run: "run|runs|ran|running",
    say: "say|says|said|saying",
    see: "see|sees|saw|seen|seeing",
    seek: "seek|seeks|sought|seeking",
    sell: "sell|sells|sold|selling",
    send: "send|sends|sent|sending",
    set: "set|sets|setting",
    shed: "shed|sheds|shedding",
    show: "show|shows|showed|shown|showing",
    speak: "speak|speaks|spoke|spoken|speaking",
    stand: "stand|stands|stood|standing",
    strike: "strike|strikes|struck|striking",
    take: "take|takes|took|taken|taking",
    tell: "tell|tells|told|telling",
    think: "think|thinks|thought|thinking",
    throw: "throw|throws|threw|thrown|throwing",
    wear: "wear|wears|wore|worn|wearing",
    win: "win|wins|won|winning",
    write: "write|writes|wrote|written|writing",
  };

  function clozeTokenPattern(tok, allowInflect) {
    const low = tok.toLowerCase();
    if (/^(someone|something|somebody|one['’]s|oneself)$/.test(low)) {
      return "(?:[a-zA-Z0-9'’-]+(?:\\s+[a-zA-Z0-9'’-]+){0,4})";
    }
    if (allowInflect && IRREGULAR_CLOZE_FORMS[low]) {
      return `(?:${IRREGULAR_CLOZE_FORMS[low]})`;
    }
    if (allowInflect && tok.length >= 4) {
      return `${escapeRegex(tok.slice(0, -1))}[a-zA-Z'-]*`;
    }
    return allowInflect ? `${escapeRegex(tok)}[a-zA-Z'-]*` : escapeRegex(tok);
  }

  function buildClozeHtml(word) {
    const cleanTerm = word.term.replace(/\s*\([^)]*\)/g, "").replace(/\u2011/g, "-").trim();
    const example = (word.exampleEn || "").trim();
    if (example && cleanTerm) {
      const parts = cleanTerm.split(/\s+/).filter(Boolean);
      const candidates = [];

      // 1. Exact / single-word stem
      if (parts.length === 1) {
        candidates.push(`\\b${clozeTokenPattern(parts[0], true)}\\b`);
      } else {
        // Exact multi-word
        candidates.push(`\\b${parts.map(escapeRegex).join("[\\s-]+")}[a-zA-Z]*\\b`);
        // Multi-word with inflected leading verb / last word / placeholder slots
        const flexTokens = parts.map((p, idx) =>
          clozeTokenPattern(p, idx === 0 || idx === parts.length - 1)
        );
        candidates.push(`\\b${flexTokens.join("[\\s-]+")}\\b`);
        // Allow 1-4 inserted modifier/object words between tokens (e.g. "dignify [the tabloid's conspiracy theory] with a response")
        candidates.push(`\\b${flexTokens.join("(?:[\\s-]+(?:[a-zA-Z0-9'’-]+[\\s-]+){0,4})")}\\b`);
      }

      const safeExample = escapeHtml(example);
      for (const pat of candidates) {
        const rx = new RegExp(pat, "i");
        if (rx.test(safeExample)) {
          const blanked = safeExample.replace(
            rx,
            '<span class="cloze-blank">______</span>'
          );
          return { html: blanked, isSentence: true };
        }
      }
    }
    // Fallback to plain English definition (no Chinese literal giveaway)
    return {
      html: escapeHtml(word.meaningEn || word.meaningZh),
      isSentence: false,
    };
  }

  function normalizeTypingAnswer(str) {
    return String(str || "")
      .replace(/\s*\([^)]*\)/g, "")
      .toLowerCase()
      .replace(/[’']/g, "'")
      .replace(/[-\u2011–—]/g, " ")
      .replace(/[^a-z0-9'\s]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function buildTypingHint(term, level) {
    const clean = term.replace(/\s*\([^)]*\)/g, "").trim();
    const vowels = /^[aeiou]$/i;
    const words = clean.split(/\s+/);
    return words
      .map((w) => {
        const chars = Array.from(w);
        return chars
          .map((ch, idx) => {
            if (!/[a-z]/i.test(ch)) return ch; // keep hyphens, apostrophes, etc.
            if (vowels.test(ch)) return ch; // always show all vowels
            if (level >= 1 && idx === 0) return ch; // click 1: also show first letter
            if (level >= 2 && (idx === chars.length - 1 || idx % 2 === 0)) return ch; // click 2: reveal more consonants
            return "_";
          })
          .join(" ");
      })
      .join("   ");
  }

  function loadNextQuizQuestion() {
    const pool = getQuizPool();
    updateQuizPoolLabel();

    if (pool.length === 0 || (state.quiz.mode !== "typing" && state.words.length < 4)) {
      state.quiz.currentWord = null;
      state.quiz.options = [];
      state.quiz.answered = false;
      dom.quizBadges.innerHTML = "";
      dom.quizPromptWord.className = "quiz-prompt-word";
      dom.quizPromptWord.textContent =
        pool.length === 0
          ? "此篩選組合沒有符合的詞彙，請調整主題類別或詞性"
          : "詞彙數量不足（最少需要 4 個詞彙）";
      dom.quizOptions.innerHTML = "";
      dom.quizTypingWrap.hidden = true;
      dom.quizFeedback.hidden = true;
      dom.btnQuizNext.hidden = true;
      return;
    }

    // In Cloze mode, prefer words that have an example sentence
    const clozePreferred =
      state.quiz.mode === "cloze"
        ? pool.filter((w) => w.exampleEn && w.exampleEn.trim().length > 0)
        : pool;
    const effectivePool = clozePreferred.length > 0 ? clozePreferred : pool;

    const target = pickWeightedWord(effectivePool);
    state.quiz.recentIds.push(target.id);
    if (state.quiz.recentIds.length > Math.min(12, Math.max(0, effectivePool.length - 1))) {
      state.quiz.recentIds.shift();
    }

    const distractors = pickSmartDistractors(target, pool);

    state.quiz.currentWord = target;
    state.quiz.options = shuffleArray([target, ...distractors]);
    state.quiz.answered = false;
    state.quiz.selectedId = null;
    state.quiz.typingCorrect = false;
    state.quiz.hintLevel = 0;
    state.quiz.justAutoMastered = false;

    renderQuiz();
    if (dom.tabQuiz && dom.tabQuiz.checked) {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }

  function renderQuiz() {
    const { currentWord, options, answered, selectedId, mode, typingCorrect, hintLevel } =
      state.quiz;
    updateQuizPoolLabel();

    dom.quizModeBar.querySelectorAll("[data-quiz-mode]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.quizMode === mode);
    });

    if (!currentWord) return;

    const letters = ["A", "B", "C", "D"];

    // Hide topic/POS hints until answered so they don't give away the answer
    if (answered) {
      dom.quizBadges.innerHTML = `
        <span class="badge badge-pos">${escapeHtml(currentWord.pos)}</span>
        <span class="badge badge-topic">${escapeHtml(currentWord.topic)}</span>
      `;
    } else {
      dom.quizBadges.innerHTML = `<span class="badge badge-type">${escapeHtml(
        currentWord.pos
      )}</span>`;
    }

    // Prompt rendering by mode
    if (mode === "cloze") {
      const cloze = buildClozeHtml(currentWord);
      dom.quizPromptWord.className = "quiz-prompt-cloze";
      dom.quizPromptWord.innerHTML = cloze.html;
      dom.quizPromptHint.textContent = cloze.isSentence
        ? "選出最適合填入空格的英文詞彙"
        : "根據英文釋義，選出對應的英文詞彙";
    } else if (mode === "typing") {
      dom.quizPromptWord.className = "quiz-prompt-word";
      dom.quizPromptWord.textContent = currentWord.meaningZh;
      dom.quizPromptHint.textContent = "請直接輸入對應的英文詞彙或片語";
    } else {
      dom.quizPromptWord.className = "quiz-prompt-word";
      dom.quizPromptWord.textContent = currentWord.meaningZh;
      dom.quizPromptHint.textContent = "邊個英文詞彙是這個意思？";
    }

    // Options vs Typing input
    if (mode === "typing") {
      dom.quizOptions.innerHTML = "";
      dom.quizTypingWrap.hidden = false;
      dom.quizTypingInput.disabled = answered;
      dom.btnTypingHint.disabled = answered || hintLevel >= 2;
      dom.btnTypingSubmit.disabled = answered;
      dom.quizTypingInput.classList.toggle("is-correct", answered && typingCorrect);
      dom.quizTypingInput.classList.toggle("is-wrong", answered && !typingCorrect);

      if (!answered) {
        dom.quizTypingHintText.textContent = buildTypingHint(currentWord.term, hintLevel);
        dom.quizTypingHintText.hidden = false;
        if (document.activeElement !== dom.quizTypingInput) {
          dom.quizTypingInput.value = "";
        }
      }
    } else {
      dom.quizTypingWrap.hidden = true;
      dom.quizOptions.innerHTML = options
        .map((opt, idx) => {
          let extraClass = "";
          let trailingIcon = "";

          if (answered) {
            if (opt.id === currentWord.id) {
              extraClass = "is-correct";
              trailingIcon = `
                <span class="option-check" aria-label="正確答案">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="12" cy="12" r="10"></circle>
                    <polyline points="8.5 12.5 11 15 15.5 9.5"></polyline>
                  </svg>
                </span>`;
            } else if (opt.id === selectedId) {
              extraClass = "is-wrong";
              trailingIcon = `
                <span class="option-cross" aria-label="答錯">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="12" cy="12" r="10"></circle>
                    <line x1="15" y1="9" x2="9" y2="15"></line>
                    <line x1="9" y1="9" x2="15" y2="15"></line>
                  </svg>
                </span>`;
            }
          }

          const distractorMeaningHtml =
            answered && opt.id !== currentWord.id && opt.meaningZh
              ? `<span class="option-meaning-zh">${escapeHtml(opt.meaningZh)}</span>`
              : "";

          return `
            <button type="button" class="quiz-option ${extraClass}" data-option-id="${escapeHtml(
            opt.id
          )}" ${answered ? "disabled" : ""}>
              <span class="option-letter">${letters[idx]}</span>
              <span class="option-body">
                <span class="option-text">${escapeHtml(opt.term)}</span>
                ${distractorMeaningHtml}
              </span>
              ${trailingIcon}
            </button>
          `;
        })
        .join("");
    }

    if (answered) {
      const isCorrect = mode === "typing" ? typingCorrect : selectedId === currentWord.id;
      const zhSummary = mode === "cloze" ? `【${currentWord.meaningZh}】 ` : "";
      const detailSentence = currentWord.exampleEn || currentWord.meaningEn || "";
      const tipNote = currentWord.exampleZh
        ? `（${currentWord.exampleZh}）`
        : currentWord.tip
        ? `（${currentWord.tip}）`
        : "";
      const autoMasterNote = state.quiz.justAutoMastered
        ? ` <strong>🎉 累積答啱 3 次，已自動標記為「已掌握」！</strong>`
        : "";

      dom.quizFeedback.classList.toggle("is-wrong", !isCorrect);
      dom.quizFeedback.innerHTML = `
        <div class="quiz-feedback-top">
          <span class="quiz-feedback-lead">${
            isCorrect
              ? `答啱！${escapeHtml(currentWord.term)}`
              : `答錯！答案：${escapeHtml(currentWord.term)}`
          }</span>
          <div class="quiz-feedback-actions">
            <button type="button" class="btn-feedback-mini" data-feedback-action="speak">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
              </svg>
              <span>發音</span>
            </button>
            <button type="button" class="btn-feedback-mini ${
              currentWord.mastered ? "is-mastered" : ""
            }" data-feedback-action="toggle-mastery">
              <span>${currentWord.mastered ? "已掌握 ✓" : "標記掌握"}</span>
            </button>
          </div>
        </div>
        <div class="quiz-feedback-body">
          ${zhSummary ? `<span>${escapeHtml(zhSummary)}</span>` : ""}
          ${
            detailSentence
              ? `<span class="quiz-feedback-en">${escapeHtml(detailSentence)}</span>`
              : ""
          }
          ${tipNote ? `<span>${escapeHtml(tipNote)}</span>` : ""}
          ${autoMasterNote}
        </div>
      `;
      dom.quizFeedback.hidden = false;
      dom.quizNextDock.hidden = false;
      dom.btnQuizNext.hidden = false;
    } else {
      dom.quizFeedback.hidden = true;
      dom.quizNextDock.hidden = true;
      dom.btnQuizNext.hidden = true;
    }
  }

  function recordQuizResult(isCorrect) {
    if (!state.quiz.currentWord) return;
    // Always resolve the live word object in state.words (guards against async cloud re-hydration)
    const target =
      state.words.find((w) => w.id === state.quiz.currentWord.id) ||
      state.quiz.currentWord;
    state.quiz.currentWord = target;

    state.quiz.answered = true;
    state.quiz.justAutoMastered = false;
    state.quiz.sessionTotal += 1;

    const todayStr = new Date().toISOString().slice(0, 10);
    if (state.dailyStats.date !== todayStr) {
      state.dailyStats = { date: todayStr, count: 1 };
    } else {
      state.dailyStats.count += 1;
    }

    if (isCorrect) {
      state.quiz.sessionCorrect += 1;
      target.correctCount = (target.correctCount || 0) + 1;
      if (state.autoMaster && !target.mastered && target.correctCount >= 3) {
        target.mastered = true;
        state.quiz.justAutoMastered = true;
      }
    } else {
      target.wrongCount = (target.wrongCount || 0) + 1;
      target.lastWrongAt = Date.now();
    }

    saveState();
    renderHero();
    renderFilterPills();
    renderLibrary();
    renderQuiz();
  }

  function handleQuizAnswer(optionId) {
    if (state.quiz.answered || !state.quiz.currentWord) return;
    state.quiz.selectedId = optionId;
    recordQuizResult(optionId === state.quiz.currentWord.id);
  }

  function handleTypingSubmit(e) {
    e.preventDefault();
    if (state.quiz.answered || !state.quiz.currentWord) return;
    const typed = normalizeTypingAnswer(dom.quizTypingInput.value);
    if (!typed) {
      showToast("請輸入答案");
      return;
    }
    const expected = normalizeTypingAnswer(state.quiz.currentWord.term);
    const isCorrect = typed === expected;
    state.quiz.typingCorrect = isCorrect;
    recordQuizResult(isCorrect);
  }

  // =========================================================================
  // 8. Add Word: AI Enrichment (/api/enrich) + Dictionary Fallback
  // =========================================================================
  const POS_EN_TO_ZH = {
    noun: "名詞",
    verb: "動詞",
    adjective: "形容詞",
    adverb: "副詞",
    phrase: "片語",
    idiom: "片語",
  };

  const TOPIC_RULES = [
    {
      topic: "政治與制度",
      keywords: /\b(politic|democra|law|legal|court|judge|govern|policy|vote|voter|elect|regulat|state|institut|authorit|constitut|civic|regime|senate|congress|parliament|bureaucrac|legislat|sovereign|populist|ideolog|partisan|public office)\w*/gi,
    },
    {
      topic: "地緣政治與戰略",
      keywords: /\b(geopolit|war|warfare|militar|diploma|tariff|sanction|alliance|ally|border|conflict|strateg|deterren|global|empire|imperial|foreign|treaty|rival|hegemon|invasion|security|superpower|blockade)\w*/gi,
    },
    {
      topic: "AI 與數碼科技",
      keywords: /\b(ai|artificial intelligence|algorithm|software|digital|tech|technology|data|cyber|platform|automat|machine|model|computer|internet|bot|network|app|silicon|code|coding|virtual|online|server|cloud|sensor|robot|crypto)\w*/gi,
    },
    {
      topic: "經濟與職場市場",
      keywords: /\b(econom|market|financ|money|tax|labor|labour|work|worker|job|wage|salary|corporat|business|capital|wealth|price|profit|debt|invest|company|career|trade|industr|inflation|recession|monopoly|bank|stock|employ|hiring|startup|income|poverty|housing)\w*/gi,
    },
    {
      topic: "媒體與論述說服",
      keywords: /\b(media|news|press|propaganda|rhetoric|narrative|speech|claim|truth|fact|debate|opinion|persuad|journalis|headline|discourse|spin|rumor|rumour|broadcast|editorial|viral|misinform|disinform|censor|frame|framing|argument|publicity)\w*/gi,
    },
    {
      topic: "心理、道德與社會",
      keywords: /\b(emotion|feel|feeling|mind|mental|moral|ethic|shame|pride|anxiet|anxious|trust|social|societ|family|parent|relation|identit|personalit|behav|human|empath|ego|character|grief|fear|guilt|virtue|status|norm|belong|alienat|narciss|trauma|habit|desire|jealous|envy|anger|stress|resilien)\w*/gi,
    },
    {
      topic: "文化、藝術與生活",
      keywords: /\b(art|artist|music|film|movie|cinema|book|literat|fashion|style|aesthetic|beaut|design|taste|cultur|leisure|food|cuisine|travel|creativ|writ|novel|poem|poetry|museum|theater|theatre|architect|luxury|trend|decor|craft|drama|genre|critic)\w*/gi,
    },
    {
      topic: "科學、健康與風險",
      keywords: /\b(scien|health|medic|disease|illness|biolog|brain|neuro|climate|nature|natural|environ|risk|disaster|virus|pandem|energy|physic|planet|carbon|research|species|body|gene|genetic|doctor|drug|patient|ecology|weather|ecosystem|catastroph|toxic|immune)\w*/gi,
    },
  ];

  function inferEstablishedTopic(term, meaningEn = "", meaningZh = "", exampleEn = "") {
    const text = `${term} ${meaningEn} ${exampleEn}`.toLowerCase();
    let bestTopic = "分析與論證工具";
    let bestScore = 0;

    for (const rule of TOPIC_RULES) {
      const matches = text.match(rule.keywords);
      const score = matches ? matches.length : 0;
      if (score > bestScore) {
        bestScore = score;
        bestTopic = rule.topic;
      }
    }

    // Secondary Chinese keyword hints when English gloss is sparse
    if (bestScore === 0 && meaningZh) {
      if (/[政法憲選舉制度官權]/.test(meaningZh)) return "政治與制度";
      if (/[戰略外交關稅軍事地緣]/.test(meaningZh)) return "地緣政治與戰略";
      if (/[科技數碼演算法平台程式]/.test(meaningZh)) return "AI 與數碼科技";
      if (/[經濟市場財稅職場薪企業資本]/.test(meaningZh)) return "經濟與職場市場";
      if (/[媒體輿論新聞宣傳論述修辭]/.test(meaningZh)) return "媒體與論述說服";
      if (/[心理情緒道德倫理社會人格自戀焦慮]/.test(meaningZh)) return "心理、道德與社會";
      if (/[藝術文學電影音樂美學時尚文化]/.test(meaningZh)) return "文化、藝術與生活";
      if (/[科學醫療健康氣候環境生物風險]/.test(meaningZh)) return "科學、健康與風險";
    }

    return bestTopic;
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 10000, externalSignal = null) {
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort();

    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } catch (err) {
      if (timedOut) {
        const timeoutErr = new Error("Request timed out");
        timeoutErr.code = "TIMEOUT";
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }
  }

  function sleepWithSignal(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
      };
      const timer = setTimeout(() => {
        if (signal) signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  async function translateToTraditionalChinese(text, isSingleTerm = false) {
    if (!text) return "";
    // Primary: Google Translate bilingual dictionary + neural endpoint (works in HK, no API key)
    try {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-TW&dt=t&dt=bd&q=${encodeURIComponent(
        text
      )}`;
      const res = await fetchWithTimeout(url, {}, 6000);
      if (res.ok) {
        const data = await res.json();
        // If single term and bilingual dictionary glosses (data[1]) exist, pick top 2-3 crisp glosses
        if (isSingleTerm && Array.isArray(data[1]) && data[1].length > 0) {
          const glosses = [];
          for (const group of data[1]) {
            if (Array.isArray(group[1])) {
              for (const g of group[1]) {
                const cleaned = String(g || "").trim();
                if (cleaned && !glosses.includes(cleaned)) {
                  glosses.push(cleaned);
                }
                if (glosses.length >= 3) break;
              }
            }
            if (glosses.length >= 3) break;
          }
          if (glosses.length > 0) {
            return glosses.join("；");
          }
        }
        // Otherwise use neural translation segments (data[0])
        if (Array.isArray(data[0])) {
          const joined = data[0]
            .map((seg) => (Array.isArray(seg) ? seg[0] : ""))
            .join("")
            .trim();
          if (joined && joined.toLowerCase() !== text.trim().toLowerCase()) {
            return joined;
          }
        }
      }
    } catch {
      // Fall through to secondary fallback
    }

    // Fallback: MyMemory
    try {
      const res = await fetchWithTimeout(
        `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=en|zh-TW`,
        {},
        6000
      );
      if (!res.ok) return "";
      const data = await res.json();
      const translated = (data && data.responseData && data.responseData.translatedText) || "";
      const cleaned = translated.trim();
      if (!cleaned || cleaned.toLowerCase() === text.trim().toLowerCase()) {
        return "";
      }
      return cleaned;
    } catch {
      return "";
    }
  }

  function mapAiPayloadToMeta(data, fallbackZh = "") {
    if (!data || !data.term) return null;
    return {
      cleanWord: data.term,
      corrected: Boolean(data.corrected),
      ipa: data.ipa || "",
      posZh: data.pos || (data.term.includes(" ") ? "片語" : "名詞"),
      topic: data.topic || "分析與論證工具",
      meaningZh: data.meaningZh || fallbackZh || "",
      meaningEn: data.meaningEn || "",
      exampleEn: data.exampleEn || "",
      exampleZh: data.exampleZh || "",
      tip: data.tip || "",
      viaAi: true,
    };
  }

  async function fetchAiEnrichment(termInput, userMeaningZh = "") {
    if (!window.location.protocol.startsWith("http")) {
      return null;
    }
    try {
      const res = await fetchWithTimeout(
        "/api/enrich",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            term: termInput.trim(),
            meaningZh: userMeaningZh.trim(),
          }),
        },
        32000
      );
      if (!res.ok) return null;
      const data = await res.json();
      return mapAiPayloadToMeta(data, userMeaningZh);
    } catch (err) {
      console.warn("AI enrichment unavailable, falling back to dictionary:", err);
      return null;
    }
  }

  async function fetchAiEnrichmentBatch(items, signal = null) {
    if (!window.location.protocol.startsWith("http")) {
      return { ok: false, reason: "離線模式無法連線至 AI 服務", items: [] };
    }
    try {
      const res = await fetchWithTimeout(
        "/api/enrich",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: items.map((it) => ({
              term: it.term,
              meaningZh: it.customZh || "",
            })),
          }),
        },
        42000,
        signal
      );

      if (!res.ok) {
        const reason =
          res.status === 429
            ? "AI 免費伺服器暫時繁忙（429），請稍候幾秒再重試"
            : res.status === 504
            ? "AI 查詢逾時（504），請再試一次"
            : `AI 服務暫時無法使用（${res.status}）`;
        return { ok: false, reason, status: res.status, items: [] };
      }

      const data = await res.json().catch(() => null);
      if (!data || !Array.isArray(data.items)) {
        return { ok: false, reason: "AI 回傳格式異常，請重試", items: [] };
      }

      return {
        ok: true,
        items: items.map((it, idx) => mapAiPayloadToMeta(data.items[idx], it.customZh)),
      };
    } catch (err) {
      if (err && err.name === "AbortError" && signal && signal.aborted) {
        throw err;
      }
      const reason =
        err && err.code === "TIMEOUT"
          ? "連線逾時（請檢查網絡後再試）"
          : "網絡連線異常，無法聯絡 AI 服務";
      return { ok: false, reason, items: [] };
    }
  }

  async function fetchWordMetadata(termInput, userMeaningZh = "") {
    const cleanWord = termInput.trim().replace(/\s*\([^)]*\)/g, "");

    // Tier 2 Primary: Vercel /api/enrich (OpenRouter AI -> HK Traditional Chinese, typo fix, natural example & tip)
    const aiMeta = await fetchAiEnrichment(cleanWord, userMeaningZh);
    if (aiMeta) {
      return aiMeta;
    }

    // Fallback when offline or opening index.html via file://
    const [dictRes, wordZh] = await Promise.all([
      fetchWithTimeout(
        `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(cleanWord)}`,
        {},
        6000
      ).catch(() => null),
      translateToTraditionalChinese(cleanWord, true),
    ]);

    let ipa = "";
    let posZh = cleanWord.includes(" ") ? "片語" : "名詞";
    let defEn = "";
    let exampleEn = "";

    if (dictRes && dictRes.ok) {
      let entries = null;
      try {
        entries = await dictRes.json();
      } catch {
        entries = null;
      }
      const entry = Array.isArray(entries) ? entries[0] : null;
      if (entry) {
        ipa = entry.phonetic || "";
        if (!ipa && Array.isArray(entry.phonetics)) {
          const withText = entry.phonetics.find((p) => p && p.text);
          if (withText) ipa = withText.text;
        }

        const firstMeaning = Array.isArray(entry.meanings) ? entry.meanings[0] : null;
        const posEn =
          firstMeaning && firstMeaning.partOfSpeech
            ? firstMeaning.partOfSpeech.toLowerCase()
            : "";
        posZh = POS_EN_TO_ZH[posEn] || posZh;

        if (firstMeaning && Array.isArray(firstMeaning.definitions)) {
          const firstDef = firstMeaning.definitions[0];
          if (firstDef && firstDef.definition) defEn = firstDef.definition;
          const withExample = firstMeaning.definitions.find((d) => d && d.example);
          if (withExample) exampleEn = withExample.example;
        }
      }
    }

    let finalZh = wordZh;
    if (!finalZh && defEn) {
      finalZh = await translateToTraditionalChinese(defEn, false);
    }

    const topic = inferEstablishedTopic(cleanWord, defEn, finalZh, exampleEn);

    return {
      cleanWord,
      corrected: false,
      ipa,
      posZh,
      topic,
      meaningZh: finalZh,
      meaningEn: defEn,
      exampleEn,
      exampleZh: "",
      tip: "",
      viaAi: false,
    };
  }

  function normalizeTermKey(term) {
    return String(term || "")
      .replace(/\s*\([^)]*\)/g, "")
      .toLowerCase()
      .replace(/[’']/g, "'")
      .replace(/[-–—]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function findExistingWord(term) {
    const key = normalizeTermKey(term);
    if (!key) return null;
    return state.words.find((w) => normalizeTermKey(w.term) === key) || null;
  }

  function renderDuplicateWarning(existingWord) {
    if (!existingWord) {
      dom.duplicateWarningBox.hidden = true;
      dom.duplicateWarningBox.innerHTML = "";
      delete dom.duplicateWarningBox.dataset.existingId;
      return;
    }

    dom.duplicateWarningBox.dataset.existingId = existingWord.id;
    const statusText = existingWord.mastered ? "已掌握" : "學習中";
    dom.duplicateWarningBox.innerHTML = `
      <span class="duplicate-warning-title">「${escapeHtml(existingWord.term)}」已經在字庫內</span>
      <span>${escapeHtml(existingWord.meaningZh || "")}</span>
      <span class="duplicate-warning-meta">${escapeHtml(existingWord.topic)} · ${escapeHtml(
      existingWord.pos
    )} · ${statusText}（Quiz 答啱 ${existingWord.correctCount || 0} · 答錯 ${
      existingWord.wrongCount || 0
    }）</span>
      <div class="duplicate-actions">
        <button type="button" class="btn-dup-action btn-dup-view" data-dup-action="view">在字庫中查看</button>
        <button type="button" class="btn-dup-action btn-dup-update" data-dup-action="update">更新現有詞彙</button>
      </div>
    `;
    dom.duplicateWarningBox.hidden = false;
  }

  function jumpToExistingWord(word) {
    state.filters.status = "all";
    state.filters.topic = "all";
    state.filters.pos = "all";
    state.filters.search = word.term.replace(/\s*\([^)]*\)/g, "").trim();
    state.visibleLimit = PAGE_SIZE;
    state.expandedIds.add(word.id);

    dom.searchInput.value = state.filters.search;
    renderFilterPills();
    renderLibrary();
    switchTab("library");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function applyFormUpdateToExisting(existingWord) {
    const newIpa = dom.inputIpa.value.trim();
    const newMeaningZh = dom.inputMeaningZh.value.trim();
    const newMeaningEn = dom.inputMeaningEn.value.trim();
    const newTopic = dom.inputTopic.value.trim();
    const newPos = dom.inputPos.value.trim();
    const newExampleEn = dom.inputExampleEn.value.trim();
    const newExampleZh = dom.addForm.dataset.aiExampleZh || "";
    const newTip = dom.inputTip.value.trim();

    if (newIpa) existingWord.ipa = newIpa;
    if (newMeaningZh) existingWord.meaningZh = newMeaningZh;
    if (newMeaningEn) existingWord.meaningEn = newMeaningEn;
    if (newTopic) {
      existingWord.topic = newTopic;
      existingWord.topicEn = newTopic;
    }
    if (newPos) {
      existingWord.pos = newPos;
      existingWord.wordType =
        existingWord.term.includes(" ") || newPos.includes("片語") ? "片語" : "單字";
    }
    if (newExampleEn) existingWord.exampleEn = newExampleEn;
    if (newExampleZh) existingWord.exampleZh = newExampleZh;
    if (newTip) existingWord.tip = newTip;

    if (!existingWord.isCustom) {
      state.overridesById[existingWord.id] = {
        ipa: existingWord.ipa,
        meaningZh: existingWord.meaningZh,
        meaningEn: existingWord.meaningEn,
        topic: existingWord.topic,
        topicEn: existingWord.topicEn,
        pos: existingWord.pos,
        wordType: existingWord.wordType,
        exampleEn: existingWord.exampleEn,
        exampleZh: existingWord.exampleZh,
        tip: existingWord.tip,
      };
    }

    saveState();
    renderHero();
    renderFilterPills();
    renderLibrary();

    dom.addForm.reset();
    delete dom.addForm.dataset.aiExampleZh;
    renderDuplicateWarning(null);
    jumpToExistingWord(existingWord);
    showToast(`已更新「${existingWord.term}」（已保留原有學習進度）`);
  }

  async function lookupEnglishDictionary(termInput) {
    const cleanWord = termInput.trim().replace(/\s*\([^)]*\)/g, "");
    if (!cleanWord) {
      showToast("請先輸入英文詞彙");
      return;
    }

    dom.btnLookupDict.disabled = true;
    dom.btnLookupDict.textContent = "AI 查詢中...";

    try {
      const meta = await fetchWordMetadata(cleanWord, dom.inputMeaningZh.value);

      if (!meta.meaningEn && !meta.meaningZh) {
        showToast(`找不到「${cleanWord}」的資料，可直接手動輸入`);
        return;
      }

      dom.inputTerm.value = meta.cleanWord;
      if (meta.ipa) dom.inputIpa.value = meta.ipa;
      if (meta.posZh) dom.inputPos.value = meta.posZh;
      if (meta.topic) dom.inputTopic.value = meta.topic;
      if (meta.meaningZh) dom.inputMeaningZh.value = meta.meaningZh;
      if (meta.meaningEn) dom.inputMeaningEn.value = meta.meaningEn;
      if (meta.exampleEn) dom.inputExampleEn.value = meta.exampleEn;
      if (meta.tip) dom.inputTip.value = meta.tip;
      dom.addForm.dataset.aiExampleZh = meta.exampleZh || "";

      const existing = findExistingWord(meta.cleanWord);
      renderDuplicateWarning(existing);

      if (existing) {
        showToast(`「${existing.term}」已在字庫內，可選擇查看或更新現有詞彙`);
      } else if (meta.corrected) {
        showToast(`已自動修正為「${meta.cleanWord}」並生成釋義與例句（${meta.topic}）`);
      } else if (meta.meaningZh) {
        showToast(`已自動填入「${meta.cleanWord}」（分類：${meta.topic}）`);
      } else {
        showToast(`已查到「${meta.cleanWord}」的英文釋義，請補上中文意思`);
      }
    } catch (err) {
      console.error("Dictionary lookup failed:", err);
      showToast("查詢失敗，請檢查網絡連線");
    } finally {
      dom.btnLookupDict.disabled = false;
      dom.btnLookupDict.textContent = "查字典";
    }
  }

  async function handleAddWordSubmit(event) {
    event.preventDefault();

    let term = dom.inputTerm.value.trim();
    let meaningZh = dom.inputMeaningZh.value.trim();
    if (!term || !meaningZh) {
      showToast("請填寫英文詞彙及中文意思");
      return;
    }

    // Check duplicate before calling AI
    const preExisting = findExistingWord(term);
    if (preExisting) {
      renderDuplicateWarning(preExisting);
      showToast(`「${preExisting.term}」已經在字庫內，請選擇查看或更新現有詞彙`);
      return;
    }

    const submitBtn = dom.addForm.querySelector('button[type="submit"]');
    let ipa = dom.inputIpa.value.trim();
    let pos = dom.inputPos.value.trim();
    let meaningEn = dom.inputMeaningEn.value.trim();
    let exampleEn = dom.inputExampleEn.value.trim();
    let exampleZh = dom.addForm.dataset.aiExampleZh || "";
    let tip = dom.inputTip.value.trim();
    let topic = dom.inputTopic.value.trim();

    const needsAiEnrich =
      !exampleEn || !exampleZh || !tip || !meaningEn || !ipa || !pos || !topic;
    let wasCorrected = false;

    if (needsAiEnrich) {
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = "AI 正在生成用法同例句...";
      }
      try {
        const meta = await fetchWordMetadata(term, meaningZh);
        if (meta.corrected && meta.cleanWord) {
          term = meta.cleanWord;
          wasCorrected = true;
          dom.inputTerm.value = term;
        }
        if (!ipa) ipa = meta.ipa;
        if (!pos) pos = meta.posZh;
        if (!meaningEn) meaningEn = meta.meaningEn;
        if (!exampleEn) {
          exampleEn = meta.exampleEn;
          exampleZh = meta.exampleZh;
        } else if (!exampleZh && meta.exampleZh) {
          exampleZh = meta.exampleZh;
        }
        if (!tip) tip = meta.tip;
        if (!topic) topic = meta.topic;

        // Re-check duplicate after AI typo correction (e.g. Advocado -> Avocado)
        const postExisting = findExistingWord(term);
        if (postExisting) {
          if (ipa) dom.inputIpa.value = ipa;
          if (pos) dom.inputPos.value = pos;
          if (meaningEn) dom.inputMeaningEn.value = meaningEn;
          if (exampleEn) dom.inputExampleEn.value = exampleEn;
          if (tip) dom.inputTip.value = tip;
          if (topic) dom.inputTopic.value = topic;
          dom.addForm.dataset.aiExampleZh = exampleZh || "";
          renderDuplicateWarning(postExisting);
          showToast(`修正後的「${postExisting.term}」已在字庫內，可選擇查看或更新`);
          return;
        }
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = "加入字庫";
        }
      }
    }

    pos = pos || (term.includes(" ") ? "片語" : "名詞");
    topic = topic || inferEstablishedTopic(term, meaningEn, meaningZh, exampleEn);
    const wordType =
      term.includes(" ") || pos.includes("片語") ? "片語" : "單字";

    const newWord = {
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      term,
      ipa,
      meaningZh,
      meaningEn,
      topic,
      topicEn: topic,
      moduleNum: 0,
      pos,
      wordType,
      exampleEn,
      exampleZh,
      tip,
      freq: 1,
      mastered: false,
      correctCount: 0,
      wrongCount: 0,
      createdAt: Date.now(),
      isCustom: true,
    };

    state.words.unshift(newWord);
    state.filters.status = "all";
    state.filters.topic = "all";
    state.filters.pos = "all";
    state.filters.sort = "newest";
    state.visibleLimit = PAGE_SIZE;

    saveState();
    renderHero();
    renderFilterPills();
    renderLibrary();

    dom.addForm.reset();
    delete dom.addForm.dataset.aiExampleZh;
    renderDuplicateWarning(null);

    switchTab("library");
    showToast(
      wasCorrected
        ? `已自動修正為「${term}」並加入字庫`
        : `已加入「${term}」到字庫`
    );
  }

  const BATCH_CHUNK_SIZE = 3;
  const BATCH_CHUNK_DELAY_MS = 1500;
  let batchImportAbortController = null;

  function renderBatchSummary(
    addedTerms,
    skippedExisting,
    skippedInBatch,
    failedTerms = [],
    failReason = "",
    wasCancelled = false
  ) {
    const lines = [];
    if (addedTerms.length > 0) {
      lines.push(
        `<span class="batch-summary-added">✓ 已新增並儲存 ${addedTerms.length} 個詞彙：${escapeHtml(
          addedTerms.join(", ")
        )}</span>`
      );
    } else if (failedTerms.length === 0 && !wasCancelled) {
      lines.push(`<span class="batch-summary-skipped">未新增任何詞彙（全部均已存在於字庫或重複）</span>`);
    }
    if (skippedExisting.length > 0) {
      lines.push(
        `<span class="batch-summary-skipped">• 已略過 ${skippedExisting.length} 個字庫已有詞彙：${escapeHtml(
          skippedExisting.join(", ")
        )}</span>`
      );
    }
    if (skippedInBatch.length > 0) {
      lines.push(
        `<span class="batch-summary-skipped">• 已略過 ${skippedInBatch.length} 個批次內重複詞彙：${escapeHtml(
          skippedInBatch.join(", ")
        )}</span>`
      );
    }
    if (failedTerms.length > 0) {
      const reasonText = failReason ? `（${escapeHtml(failReason)}）` : "";
      const prefix = wasCancelled ? "⏹ 已停止，尚餘" : "⚠ 未能查詢";
      lines.push(
        `<span class="batch-summary-failed">${prefix} ${failedTerms.length} 個詞彙${reasonText}：${escapeHtml(
          failedTerms.join(", ")
        )}。已保留於上方輸入框，可直接再按重試。</span>`
      );
    }

    dom.batchSummaryBox.innerHTML = lines.join("");
    dom.batchSummaryBox.hidden = false;
  }

  async function handleBatchImport() {
    if (batchImportAbortController) return;

    const raw = dom.inputBatchPaste.value.trim();
    if (!raw) {
      showToast("請先貼上至少一行詞彙");
      return;
    }

    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return;

    dom.batchSummaryBox.hidden = true;

    // Pass 1: Parse & deduplicate within the same pasted batch (prefer lines with custom Chinese meaning)
    const uniqueBatchMap = new Map();
    const skippedInBatch = [];

    for (const line of lines) {
      const sepMatch = line.match(/^(.+?)\s*(?:—|–|-|:|：|\t)\s*(.+)$/);
      const term = sepMatch
        ? sepMatch[1].trim()
        : line.replace(/^[-•*\d.)\s]+/, "").trim();
      const customZh = sepMatch ? sepMatch[2].trim() : "";
      const key = normalizeTermKey(term);
      if (!key) continue;

      if (uniqueBatchMap.has(key)) {
        const prev = uniqueBatchMap.get(key);
        if (!prev.customZh && customZh) {
          uniqueBatchMap.set(key, { term, customZh, key, rawLine: line });
        }
        skippedInBatch.push(term);
      } else {
        uniqueBatchMap.set(key, { term, customZh, key, rawLine: line });
      }
    }

    // Pass 2: Pre-AI check against existing database (saves API calls!)
    const toEnrich = [];
    const skippedExisting = [];
    const existingKeys = new Set(state.words.map((w) => normalizeTermKey(w.term)));

    for (const item of uniqueBatchMap.values()) {
      if (existingKeys.has(item.key)) {
        skippedExisting.push(item.term);
      } else {
        toEnrich.push(item);
      }
    }

    if (toEnrich.length === 0) {
      renderBatchSummary([], skippedExisting, skippedInBatch);
      showToast("所有貼上的詞彙均已存在於字庫內");
      return;
    }

    batchImportAbortController = new AbortController();
    const signal = batchImportAbortController.signal;

    dom.btnBatchImport.disabled = true;
    dom.inputBatchPaste.disabled = true;
    if (dom.btnBatchCancel) dom.btnBatchCancel.hidden = false;

    const allAddedTerms = [];
    const addedKeys = new Set();
    const failedItems = [];
    let lastFailReason = "";
    let wasCancelled = false;

    try {
      // Pass 3: Enrich in chunks of 5 with spacing delay & incremental save
      for (let start = 0; start < toEnrich.length; start += BATCH_CHUNK_SIZE) {
        if (signal.aborted) {
          wasCancelled = true;
          failedItems.push(...toEnrich.slice(start));
          break;
        }

        const chunk = toEnrich.slice(start, start + BATCH_CHUNK_SIZE);
        const end = start + chunk.length;

        if (start > 0) {
          dom.btnBatchImport.textContent = `稍候片刻避免限流，準備查詢第 ${start + 1}–${end} / ${toEnrich.length} 個...`;
          try {
            await sleepWithSignal(BATCH_CHUNK_DELAY_MS, signal);
          } catch {
            wasCancelled = true;
            failedItems.push(...toEnrich.slice(start));
            break;
          }
        }

        dom.btnBatchImport.textContent =
          chunk.length === 1
            ? `AI 正在查詢 (${end} / ${toEnrich.length})...`
            : `AI 正在查詢第 ${start + 1}–${end} / ${toEnrich.length} 個詞彙...`;

        let batchRes;
        try {
          batchRes = await fetchAiEnrichmentBatch(chunk, signal);
        } catch (err) {
          if (err && err.name === "AbortError" && signal.aborted) {
            wasCancelled = true;
            failedItems.push(...toEnrich.slice(start));
            break;
          }
          batchRes = { ok: false, reason: "查詢過程發生錯誤", items: [] };
        }

        if (!batchRes.ok) {
          lastFailReason = batchRes.reason || "AI 查詢失敗";
          failedItems.push(...chunk);
          // Show live summary right away so user sees previously saved chunks are safe
          renderBatchSummary(
            allAddedTerms,
            skippedExisting,
            skippedInBatch,
            failedItems.map((it) => it.term),
            lastFailReason,
            false
          );
          continue;
        }

        const chunkAdded = [];
        for (let j = 0; j < chunk.length; j++) {
          const item = chunk[j];
          const meta = batchRes.items[j];
          if (!meta || (!meta.meaningZh && !item.customZh)) {
            lastFailReason = lastFailReason || "部分詞彙未能取得完整釋義";
            failedItems.push(item);
            continue;
          }

          const finalTerm = meta.cleanWord || item.term;
          const finalKey = normalizeTermKey(finalTerm);

          if (existingKeys.has(finalKey)) {
            skippedExisting.push(
              meta.corrected ? `${item.term} → ${finalTerm}` : finalTerm
            );
            continue;
          }
          if (addedKeys.has(finalKey)) {
            skippedInBatch.push(
              meta.corrected ? `${item.term} → ${finalTerm}` : finalTerm
            );
            continue;
          }

          addedKeys.add(finalKey);
          existingKeys.add(finalKey);
          const pos = meta.posZh || (finalTerm.includes(" ") ? "片語" : "名詞");
          const meaningZh = item.customZh || meta.meaningZh;
          const topic =
            meta.topic ||
            inferEstablishedTopic(finalTerm, meta.meaningEn, meaningZh, meta.exampleEn);
          const isPhrase =
            finalTerm.includes(" ") || pos === "片語" || pos === "名詞片語";

          chunkAdded.push({
            id: `custom-${Date.now()}-${start + j}-${Math.random().toString(36).slice(2, 6)}`,
            term: finalTerm,
            ipa: meta.ipa,
            meaningZh,
            meaningEn: meta.meaningEn,
            topic,
            topicEn: topic,
            moduleNum: 0,
            pos,
            wordType: isPhrase ? "片語" : "單字",
            exampleEn: meta.exampleEn,
            exampleZh: meta.exampleZh,
            tip: meta.tip,
            freq: 1,
            mastered: false,
            correctCount: 0,
            wrongCount: 0,
            createdAt: Date.now() + start + j,
            isCustom: true,
          });
          allAddedTerms.push(finalTerm);
        }

        // Incremental commit: immediately save each completed chunk!
        if (chunkAdded.length > 0) {
          state.words = [...chunkAdded.reverse(), ...state.words];
          state.filters.status = "all";
          state.filters.topic = "all";
          state.filters.pos = "all";
          state.filters.sort = "newest";
          state.visibleLimit = PAGE_SIZE;

          saveState();
          renderHero();
          renderFilterPills();
          renderLibrary();
        }
      }

      // Option A: Keep ONLY failed/remaining lines in textarea for 1-tap retry
      dom.inputBatchPaste.value = failedItems.map((it) => it.rawLine).join("\n");

      renderBatchSummary(
        allAddedTerms,
        skippedExisting,
        skippedInBatch,
        failedItems.map((it) => it.term),
        lastFailReason,
        wasCancelled
      );

      const totalSkipped = skippedExisting.length + skippedInBatch.length;
      if (wasCancelled) {
        showToast(
          allAddedTerms.length > 0
            ? `已停止匯入，並已儲存 ${allAddedTerms.length} 個詞彙`
            : "已停止批次匯入"
        );
      } else if (failedItems.length > 0) {
        showToast(
          allAddedTerms.length > 0
            ? `已儲存 ${allAddedTerms.length} 個，${failedItems.length} 個可再按重試`
            : `未能查詢 ${failedItems.length} 個詞彙，請稍後再按重試`
        );
      } else if (allAddedTerms.length === 0) {
        showToast("未新增任何詞彙（均已存在或重複）");
      } else if (totalSkipped === 0) {
        switchTab("library");
        showToast(`已批次加入 ${allAddedTerms.length} 個詞彙`);
      } else {
        showToast(`已新增 ${allAddedTerms.length} 個詞彙，略過 ${totalSkipped} 個重複`);
      }
    } finally {
      batchImportAbortController = null;
      dom.btnBatchImport.disabled = false;
      dom.inputBatchPaste.disabled = false;
      dom.btnBatchImport.textContent = "批次加入字庫";
      if (dom.btnBatchCancel) dom.btnBatchCancel.hidden = true;
    }
  }

  // =========================================================================
  // 9. Settings Modal (Auto-Mastery, Backup/Restore, Reset)
  // =========================================================================
  function openSettings() {
    dom.toggleAutoMaster.checked = state.autoMaster;
    dom.settingsModal.hidden = false;
  }

  function closeSettings() {
    dom.settingsModal.hidden = true;
  }

  function exportBackupJson() {
    saveState();
    const raw = localStorage.getItem(STORAGE_KEY) || "{}";
    const blob = new Blob([raw], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const dateStr = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `vocab-backup-${dateStr}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("已匯出學習紀錄 JSON");
  }

  function importBackupJson(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || "{}"));
        if (typeof parsed !== "object" || parsed === null) {
          throw new Error("Invalid format");
        }
        localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
        initWords();
        renderHero();
        renderFilterPills();
        renderLibrary();
        closeSettings();
        showToast("已成功匯入學習紀錄");
      } catch {
        showToast("匯入失敗：檔案格式不正確");
      }
    };
    reader.readAsText(file);
  }

  function resetAllProgress() {
    if (!window.confirm("確定要重設所有「已掌握」狀態與 Quiz 紀錄嗎？（自訂新增的詞彙將會保留）")) {
      return;
    }
    for (const w of state.words) {
      w.mastered = false;
      w.correctCount = 0;
      w.wrongCount = 0;
    }
    state.quiz.sessionCorrect = 0;
    state.quiz.sessionTotal = 0;
    saveState();
    renderHero();
    renderLibrary();
    updateQuizPoolLabel();
    closeSettings();
    showToast("已重設所有學習進度");
  }

  // =========================================================================
  // 9B. Cloud Account & Supabase Auto-Sync
  // =========================================================================
  let cloudSyncTimer = null;

  function renderAuthUI() {
    const user = state.auth.user;

    if (state.auth.inRecovery) {
      dom.authSignedOutView.hidden = true;
      dom.authSignedInView.hidden = true;
      dom.authRecoveryView.hidden = false;
      return;
    }

    dom.authRecoveryView.hidden = true;

    if (user) {
      const name =
        state.auth.displayName ||
        (user.user_metadata && user.user_metadata.display_name) ||
        (user.email ? user.email.split("@")[0] : "用戶");

      dom.btnOpenAuth.classList.add("is-signed-in");
      const statusSuffix =
        state.auth.syncStatus === "syncing"
          ? "同步中..."
          : state.auth.syncStatus === "error"
          ? "同步失敗"
          : "已同步";
      dom.accountPillLabel.textContent = `${name} · ${statusSuffix}`;

      dom.authSignedOutView.hidden = true;
      dom.authSignedInView.hidden = false;
      dom.profileDisplayName.textContent = name;
      dom.profileEmail.textContent = user.email || "";

      if (state.auth.syncStatus === "syncing") {
        dom.profileSyncStatus.textContent = "正在同步到雲端...";
      } else if (state.auth.syncStatus === "error") {
        dom.profileSyncStatus.textContent = "上次同步失敗，請點擊「立即同步」重試";
      } else if (state.auth.lastSyncedAt) {
        dom.profileSyncStatus.textContent = `已同步（${state.auth.lastSyncedAt.toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        })}）`;
      } else {
        dom.profileSyncStatus.textContent = "雲端同步已啟用";
      }
    } else {
      dom.btnOpenAuth.classList.remove("is-signed-in");
      dom.accountPillLabel.textContent = "登入 / 雲端同步";
      dom.authSignedOutView.hidden = false;
      dom.authSignedInView.hidden = true;
    }
  }

  function setAuthMode(mode) {
    state.auth.mode = mode;
    const isSignUp = mode === "signup";
    const isReset = mode === "reset";

    dom.btnAuthModeSignIn.classList.toggle("is-active", !isSignUp);
    dom.btnAuthModeSignUp.classList.toggle("is-active", isSignUp);
    dom.authDisplayNameField.hidden = !isSignUp;
    dom.authPasswordField.hidden = isReset;
    dom.inputAuthPassword.required = !isReset;
    dom.btnForgotPassword.hidden = isSignUp || isReset;
    dom.btnBackToSignIn.hidden = !isReset;

    if (isReset) {
      dom.btnAuthSubmit.textContent = "寄送重設密碼電郵";
    } else if (isSignUp) {
      dom.btnAuthSubmit.textContent = "建立帳戶並同步";
      dom.inputAuthPassword.autocomplete = "new-password";
    } else {
      dom.btnAuthSubmit.textContent = "登入並同步";
      dom.inputAuthPassword.autocomplete = "current-password";
    }

    dom.authMessage.hidden = true;
  }

  function showAuthMessage(text, type = "info", targetEl = dom.authMessage) {
    targetEl.textContent = text;
    targetEl.classList.remove("is-error", "is-success");
    if (type === "error") targetEl.classList.add("is-error");
    if (type === "success") targetEl.classList.add("is-success");
    targetEl.hidden = false;
  }

  function openRecoveryModal() {
    state.auth.inRecovery = true;
    dom.authRecoveryMessage.hidden = true;
    dom.inputNewPassword.value = "";
    dom.inputConfirmPassword.value = "";
    renderAuthUI();
    dom.authModal.hidden = false;
    dom.inputNewPassword.focus();
  }

  function openAuthModal() {
    dom.authMessage.hidden = true;
    renderAuthUI();
    dom.authModal.hidden = false;
  }

  function closeAuthModal() {
    dom.authModal.hidden = true;
  }

  async function pushStateToCloud() {
    if (!supabaseClient || !state.auth.user) return;
    state.auth.syncStatus = "syncing";
    renderAuthUI();

    const user = state.auth.user;
    const displayName =
      state.auth.displayName ||
      (user.user_metadata && user.user_metadata.display_name) ||
      (user.email ? user.email.split("@")[0] : "");

    const { error } = await supabaseClient.from("user_vocab_state").upsert(
      {
        user_id: user.id,
        display_name: displayName,
        state_json: buildStatePayload(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id" }
    );

    if (error) {
      console.error("Cloud sync error:", error);
      state.auth.syncStatus = "error";
      renderAuthUI();
      return false;
    }

    state.auth.syncStatus = "synced";
    state.auth.lastSyncedAt = new Date();
    renderAuthUI();
    return true;
  }

  function scheduleCloudSync() {
    clearTimeout(cloudSyncTimer);
    cloudSyncTimer = setTimeout(() => {
      pushStateToCloud();
    }, 650);
  }

  async function pullStateFromCloud(user) {
    if (!supabaseClient || !user) return;
    state.auth.syncStatus = "syncing";
    renderAuthUI();

    const { data, error } = await supabaseClient
      .from("user_vocab_state")
      .select("display_name, state_json, updated_at")
      .eq("user_id", user.id)
      .maybeSingle();

    if (error) {
      console.error("Cloud load error:", error);
      state.auth.syncStatus = "error";
      renderAuthUI();
      return;
    }

    if (data && data.state_json && Object.keys(data.state_json).length > 0) {
      if (data.display_name) {
        state.auth.displayName = data.display_name;
      }
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data.state_json));
      } catch {
        // Ignore storage quota errors
      }
      initWords();
      // Rebind active quiz references to newly hydrated word objects so answers never mutate detached copies
      if (state.quiz.currentWord) {
        state.quiz.currentWord =
          state.words.find((w) => w.id === state.quiz.currentWord.id) || null;
      }
      if (Array.isArray(state.quiz.options) && state.quiz.options.length > 0) {
        state.quiz.options = state.quiz.options
          .map((opt) => state.words.find((w) => w.id === opt.id))
          .filter(Boolean);
      }
      renderHero();
      renderFilterPills();
      renderLibrary();
      if (state.quiz.currentWord) {
        renderQuiz();
      } else {
        updateQuizPoolLabel();
      }
      state.auth.syncStatus = "synced";
      state.auth.lastSyncedAt = new Date();
      renderAuthUI();
    } else {
      // First time on cloud for this user: upload current local progress
      await pushStateToCloud();
    }
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    if (!supabaseClient) {
      showAuthMessage("未能載入 Supabase 連線模組，請確認網絡連線後重新整理頁面。", "error");
      return;
    }

    const email = dom.inputAuthEmail.value.trim();
    const password = dom.inputAuthPassword.value;
    const displayName = dom.inputAuthName.value.trim();

    if (state.auth.mode === "reset") {
      if (!email) {
        showAuthMessage("請先輸入你註冊時使用的電郵地址。", "error");
        return;
      }

      dom.btnAuthSubmit.disabled = true;
      dom.authMessage.hidden = true;
      try {
        const redirectTo = window.location.protocol.startsWith("http")
          ? `${window.location.origin}${window.location.pathname}`
          : "https://vocab-app-seven-flax.vercel.app/";

        const { error } = await supabaseClient.auth.resetPasswordForEmail(email, {
          redirectTo,
        });

        if (error) {
          showAuthMessage(`寄送失敗：${error.message}`, "error");
          return;
        }

        showAuthMessage(
          "已寄出重設密碼電郵！請到信箱（含垃圾郵件匣）點擊連結，頁面會自動開啟「設定新密碼」視窗。",
          "success"
        );
      } finally {
        dom.btnAuthSubmit.disabled = false;
      }
      return;
    }

    if (!email || password.length < 6) {
      showAuthMessage("請輸入有效電郵及最少 6 個字元的密碼。", "error");
      return;
    }

    dom.btnAuthSubmit.disabled = true;
    dom.authMessage.hidden = true;

    try {
      if (state.auth.mode === "signup") {
        const { data, error } = await supabaseClient.auth.signUp({
          email,
          password,
          options: {
            data: { display_name: displayName || email.split("@")[0] },
          },
        });

        if (error) {
          showAuthMessage(`建立帳戶失敗：${error.message}`, "error");
          return;
        }

        // Supabase returns an empty identities array when the email is already registered & confirmed
        if (
          data.user &&
          Array.isArray(data.user.identities) &&
          data.user.identities.length === 0
        ) {
          showAuthMessage(
            "此電郵已經註冊並完成驗證，不會重複寄送驗證信。請切換到「登入」使用原有密碼登入。",
            "error"
          );
          return;
        }

        if (data.session && data.user) {
          state.auth.user = data.user;
          state.auth.displayName = displayName || email.split("@")[0];
          await pullStateFromCloud(data.user);
          dom.authForm.reset();
          closeAuthModal();
          showToast("帳戶建立成功，已開始雲端同步！");
        } else {
          showAuthMessage(
            "帳戶已建立！請到你的電郵信箱點擊驗證連結，完成後即可回來登入。",
            "success"
          );
        }
      } else {
        const { data, error } = await supabaseClient.auth.signInWithPassword({
          email,
          password,
        });

        if (error) {
          showAuthMessage(`登入失敗：${error.message}`, "error");
          return;
        }

        if (data.user) {
          state.auth.user = data.user;
          await pullStateFromCloud(data.user);
          dom.authForm.reset();
          closeAuthModal();
          showToast("登入成功，已載入雲端學習進度！");
        }
      }
    } finally {
      dom.btnAuthSubmit.disabled = false;
    }
  }

  async function handleUpdatePassword(e) {
    e.preventDefault();
    if (!supabaseClient) return;

    const newPassword = dom.inputNewPassword.value;
    const confirmPassword = dom.inputConfirmPassword.value;

    if (newPassword.length < 6) {
      showAuthMessage("新密碼最少需要 6 個字元。", "error", dom.authRecoveryMessage);
      return;
    }
    if (newPassword !== confirmPassword) {
      showAuthMessage("兩次輸入的新密碼不一致，請重新確認。", "error", dom.authRecoveryMessage);
      return;
    }

    dom.btnUpdatePassword.disabled = true;
    dom.authRecoveryMessage.hidden = true;

    try {
      const { data, error } = await supabaseClient.auth.updateUser({
        password: newPassword,
      });

      if (error) {
        showAuthMessage(`更新密碼失敗：${error.message}`, "error", dom.authRecoveryMessage);
        return;
      }

      state.auth.inRecovery = false;
      if (data && data.user) {
        state.auth.user = data.user;
        await pullStateFromCloud(data.user);
      }

      // Clean recovery tokens from URL hash
      if (window.location.hash && window.location.hash.includes("type=recovery")) {
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
      }

      renderAuthUI();
      closeAuthModal();
      showToast("密碼已更新並成功登入！");
    } finally {
      dom.btnUpdatePassword.disabled = false;
    }
  }

  async function handleSignOut() {
    if (!supabaseClient) return;
    await supabaseClient.auth.signOut();
    state.auth.user = null;
    state.auth.displayName = "";
    state.auth.inRecovery = false;
    state.auth.syncStatus = "offline";
    state.auth.lastSyncedAt = null;
    renderAuthUI();
    closeAuthModal();
    showToast("已登出雲端帳戶");
  }

  async function initCloudAuth() {
    if (!supabaseClient) {
      renderAuthUI();
      return;
    }

    const hashHasRecovery = window.location.hash.includes("type=recovery");

    supabaseClient.auth.onAuthStateChange((event, session) => {
      const nextUser = session && session.user ? session.user : null;

      if (event === "PASSWORD_RECOVERY") {
        state.auth.user = nextUser;
        openRecoveryModal();
        return;
      }

      const prevId = state.auth.user ? state.auth.user.id : null;
      const nextId = nextUser ? nextUser.id : null;

      state.auth.user = nextUser;
      if (nextUser && nextId !== prevId && !state.auth.inRecovery) {
        pullStateFromCloud(nextUser);
      } else if (!nextUser) {
        state.auth.displayName = "";
        state.auth.inRecovery = false;
        state.auth.syncStatus = "offline";
        renderAuthUI();
      }
    });

    const { data } = await supabaseClient.auth.getSession();
    if (hashHasRecovery && data && data.session && data.session.user) {
      state.auth.user = data.session.user;
      openRecoveryModal();
    } else if (data && data.session && data.session.user) {
      state.auth.user = data.session.user;
      await pullStateFromCloud(data.session.user);
    } else {
      renderAuthUI();
    }
  }

  // =========================================================================
  // 10. Event Wiring
  // =========================================================================
  function bindEvents() {
    // Top bar
    dom.btnBackTop.addEventListener("click", () => {
      switchTab("library");
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    dom.btnOpenSettings.addEventListener("click", openSettings);
    dom.btnCloseSettings.addEventListener("click", closeSettings);
    dom.settingsModal.addEventListener("click", (e) => {
      if (e.target === dom.settingsModal) closeSettings();
    });

    // Hero actions & accent toggle
    dom.accentButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        state.accent = btn.dataset.accent;
        saveState();
        renderHero();
        showToast(state.accent === "us" ? "已切換為美式發音" : "已切換為英式發音");
      });
    });

    // Tab radio change (scroll cleanly to top on view switch)
    dom.tabLibrary.addEventListener("change", () => {
      if (dom.tabLibrary.checked) {
        renderFilterPills();
        renderLibrary();
        window.scrollTo({ top: 0, behavior: "instant" });
      }
    });

    dom.tabAdd.addEventListener("change", () => {
      if (dom.tabAdd.checked) {
        window.scrollTo({ top: 0, behavior: "instant" });
      }
    });

    dom.tabQuiz.addEventListener("change", () => {
      if (dom.tabQuiz.checked) {
        if (!state.quiz.currentWord) {
          loadNextQuizQuestion();
        } else {
          updateQuizPoolLabel();
        }
        window.scrollTo({ top: 0, behavior: "instant" });
      }
    });

    // Re-tapping the already active bottom tab scrolls smoothly to top (iOS app feel)
    document.querySelectorAll(".main-tabs .tab-label").forEach((lbl) => {
      lbl.addEventListener("click", () => {
        const targetId = lbl.getAttribute("for");
        const radio = targetId ? document.getElementById(targetId) : null;
        if (radio && radio.checked) {
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
      });
    });

    // Search
    dom.searchInput.addEventListener("input", (e) => {
      state.filters.search = e.target.value;
      state.visibleLimit = PAGE_SIZE;
      updateLibraryFilterSummary();
      renderLibrary();
    });

    // Library collapsible filter panel toggle & reset
    dom.btnToggleLibraryFilters.addEventListener("click", () => {
      state.libraryFiltersOpen = !state.libraryFiltersOpen;
      dom.libraryFilterPanel.hidden = !state.libraryFiltersOpen;
      dom.btnToggleLibraryFilters.setAttribute("aria-expanded", String(state.libraryFiltersOpen));
      dom.libraryFilterChevron.classList.toggle("is-collapsed", !state.libraryFiltersOpen);
    });

    dom.btnResetLibraryFilters.addEventListener("click", () => {
      state.filters.search = "";
      state.filters.status = "all";
      state.filters.sort = "newest";
      state.filters.topic = "all";
      state.filters.pos = "all";
      state.visibleLimit = PAGE_SIZE;
      dom.searchInput.value = "";
      saveState();
      renderFilterPills();
      renderLibrary();
      showToast("已重設所有篩選與排序");
    });

    // Status pills
    dom.statusBar.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-status]");
      if (!btn) return;
      state.filters.status = btn.dataset.status;
      state.visibleLimit = PAGE_SIZE;
      renderFilterPills();
      renderLibrary();
    });

    // Sequence / Sort pills
    dom.sortBar.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-sort]");
      if (!btn) return;
      const requested = btn.dataset.sort;
      if (requested === "az") {
        state.filters.sort = state.filters.sort === "az" ? "za" : "az";
      } else if (requested === "shuffle") {
        state.filters.sort = "shuffle";
        regenerateShuffleRank();
      } else {
        state.filters.sort = requested;
        if (requested === "custom") ensureCustomOrder();
      }
      state.visibleLimit = PAGE_SIZE;
      saveState();
      renderFilterPills();
      renderLibrary();
    });

    // Topic pills
    dom.topicPills.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-topic]");
      if (!btn) return;
      state.filters.topic = btn.dataset.topic;
      state.visibleLimit = PAGE_SIZE;
      renderFilterPills();
      renderLibrary();
      // Reset current quiz pool if user switches topic
      state.quiz.currentWord = null;
    });

    // POS pills
    dom.posPills.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-pos]");
      if (!btn) return;
      state.filters.pos = btn.dataset.pos;
      state.visibleLimit = PAGE_SIZE;
      renderFilterPills();
      renderLibrary();
    });

    // Load more
    dom.btnLoadMore.addEventListener("click", () => {
      state.visibleLimit += PAGE_SIZE;
      renderLibrary();
    });

    // Delegated Vocab Card actions
    dom.vocabList.addEventListener("click", (e) => {
      const actionEl = e.target.closest("[data-action]");
      if (!actionEl) return;

      const action = actionEl.dataset.action;
      const id = actionEl.dataset.id;
      const word = state.words.find((w) => w.id === id);
      if (!word) return;

      if (action === "speak") {
        speakTerm(word.term, actionEl);
      } else if (action === "toggle-mastery") {
        word.mastered = !word.mastered;
        saveState();
        renderHero();
        renderFilterPills();
        renderLibrary();
        showToast(word.mastered ? `已標記「${word.term}」為已掌握` : `已取消「${word.term}」的已掌握狀態`);
      } else if (action === "toggle-pin") {
        const idx = state.pinnedIds.indexOf(id);
        if (idx >= 0) {
          state.pinnedIds.splice(idx, 1);
          showToast(`已取消置頂「${word.term}」`);
        } else {
          state.pinnedIds.unshift(id);
          showToast(`已置頂「${word.term}」`);
        }
        saveState();
        renderFilterPills();
        renderLibrary();
      } else if (action === "move-up" || action === "move-down") {
        ensureCustomOrder();
        const visibleIds = getFilteredWords().map((w) => w.id);
        const visIdx = visibleIds.indexOf(id);
        const swapVisIdx = action === "move-up" ? visIdx - 1 : visIdx + 1;
        if (visIdx >= 0 && swapVisIdx >= 0 && swapVisIdx < visibleIds.length) {
          const neighborId = visibleIds[swapVisIdx];
          const aIdx = state.customOrder.indexOf(id);
          const bIdx = state.customOrder.indexOf(neighborId);
          if (aIdx >= 0 && bIdx >= 0) {
            [state.customOrder[aIdx], state.customOrder[bIdx]] = [
              state.customOrder[bIdx],
              state.customOrder[aIdx],
            ];
            saveState();
            renderLibrary();
          }
        }
      } else if (action === "toggle-expand") {
        if (state.expandedIds.has(id)) {
          state.expandedIds.delete(id);
        } else {
          state.expandedIds.add(id);
        }
        renderLibrary();
      } else if (action === "delete-word") {
        if (window.confirm(`確定要刪除自訂詞彙「${word.term}」嗎？`)) {
          state.words = state.words.filter((w) => w.id !== id);
          saveState();
          renderHero();
          renderFilterPills();
          renderLibrary();
          showToast(`已刪除「${word.term}」`);
        }
      }
    });

    // Quiz mode switcher
    dom.quizModeBar.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-quiz-mode]");
      if (!btn) return;
      state.quiz.mode = btn.dataset.quizMode;
      if (
        state.quiz.mode === "typing" &&
        TYPING_EXCLUDED_POS.has(state.quiz.filters.pos)
      ) {
        state.quiz.filters.pos = "all";
      }
      state.quiz.recentIds = [];
      renderQuizFilterPills();
      loadNextQuizQuestion();
    });

    // Quiz filter panel toggle & pills
    dom.btnToggleQuizFilters.addEventListener("click", () => {
      state.quiz.filtersOpen = !state.quiz.filtersOpen;
      dom.quizFilterPanel.hidden = !state.quiz.filtersOpen;
      dom.btnToggleQuizFilters.setAttribute("aria-expanded", String(state.quiz.filtersOpen));
      dom.quizFilterChevron.classList.toggle("is-collapsed", !state.quiz.filtersOpen);
    });

    dom.toggleExcludeMastered.addEventListener("change", (e) => {
      state.quiz.filters.excludeMastered = e.target.checked;
      state.quiz.recentIds = [];
      saveState();
      renderQuizFilterPills();
      loadNextQuizQuestion();
    });

    dom.togglePrioritizeReview.addEventListener("change", (e) => {
      state.quiz.filters.prioritizeReview = e.target.checked;
      saveState();
      updateQuizPoolLabel();
      showToast(
        state.quiz.filters.prioritizeReview
          ? "已開啟：加強「最需複習」出題比例"
          : "已關閉：恢復一般均衡出題"
      );
    });

    dom.quizTopicPills.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-quiz-topic]");
      if (!btn) return;
      state.quiz.filters.topic = btn.dataset.quizTopic;
      state.quiz.recentIds = [];
      renderQuizFilterPills();
      loadNextQuizQuestion();
    });

    dom.quizPosPills.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-quiz-pos]");
      if (!btn || btn.disabled) return;
      state.quiz.filters.pos = btn.dataset.quizPos;
      state.quiz.recentIds = [];
      renderQuizFilterPills();
      loadNextQuizQuestion();
    });

    // Quiz options, typing form, feedback quick actions & Next button
    dom.quizOptions.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-option-id]");
      if (!btn || btn.disabled) return;
      handleQuizAnswer(btn.dataset.optionId);
    });

    dom.quizTypingWrap.addEventListener("submit", handleTypingSubmit);
    dom.btnTypingHint.addEventListener("click", () => {
      if (state.quiz.answered || !state.quiz.currentWord) return;
      state.quiz.hintLevel = Math.min(2, state.quiz.hintLevel + 1);
      renderQuiz();
      dom.quizTypingInput.focus();
    });

    dom.quizFeedback.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-feedback-action]");
      if (!btn || !state.quiz.currentWord) return;
      const action = btn.dataset.feedbackAction;
      const word =
        state.words.find((w) => w.id === state.quiz.currentWord.id) ||
        state.quiz.currentWord;
      state.quiz.currentWord = word;

      if (action === "speak") {
        speakTerm(word.term, btn);
      } else if (action === "toggle-mastery") {
        word.mastered = !word.mastered;
        state.quiz.justAutoMastered = false;
        saveState();
        renderHero();
        renderFilterPills();
        renderLibrary();
        renderQuiz();
        showToast(word.mastered ? `已標記「${word.term}」為已掌握` : `已取消「${word.term}」的已掌握狀態`);
      }
    });

    dom.btnQuizNext.addEventListener("click", loadNextQuizQuestion);

    // Keyboard shortcuts on Quiz tab
    document.addEventListener("keydown", (e) => {
      if (!dom.tabQuiz.checked || !dom.settingsModal.hidden) return;
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;

      if (!state.quiz.answered) {
        const keyMap = { a: 0, b: 1, c: 2, d: 3, "1": 0, "2": 1, "3": 2, "4": 3 };
        const idx = keyMap[e.key.toLowerCase()];
        if (idx !== undefined && state.quiz.options[idx]) {
          handleQuizAnswer(state.quiz.options[idx].id);
        }
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        loadNextQuizQuestion();
      }
    });

    // Add Word form, live duplicate check, dictionary lookup & batch import
    dom.addForm.addEventListener("submit", handleAddWordSubmit);
    dom.inputTerm.addEventListener("input", () => {
      const existing = findExistingWord(dom.inputTerm.value);
      renderDuplicateWarning(existing);
    });
    dom.duplicateWarningBox.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-dup-action]");
      if (!btn) return;
      const existingId = dom.duplicateWarningBox.dataset.existingId;
      const existingWord = state.words.find((w) => w.id === existingId);
      if (!existingWord) return;
      if (btn.dataset.dupAction === "view") {
        jumpToExistingWord(existingWord);
      } else if (btn.dataset.dupAction === "update") {
        applyFormUpdateToExisting(existingWord);
      }
    });
    dom.btnLookupDict.addEventListener("click", () => {
      lookupEnglishDictionary(dom.inputTerm.value);
    });
    dom.btnBatchImport.addEventListener("click", handleBatchImport);
    if (dom.btnBatchCancel) {
      dom.btnBatchCancel.addEventListener("click", () => {
        if (batchImportAbortController) {
          batchImportAbortController.abort();
        }
      });
    }

    // Settings modal controls
    dom.toggleAutoMaster.addEventListener("change", (e) => {
      state.autoMaster = e.target.checked;
      saveState();
      showToast(state.autoMaster ? "已開啟：答啱 3 次自動標記已掌握" : "已關閉自動標記已掌握");
    });

    dom.btnExportJson.addEventListener("click", exportBackupJson);
    dom.importJsonInput.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) importBackupJson(file);
      e.target.value = "";
    });
    dom.btnResetProgress.addEventListener("click", resetAllProgress);

    // Cloud Auth Modal controls
    dom.btnOpenAuth.addEventListener("click", openAuthModal);
    dom.btnCloseAuth.addEventListener("click", closeAuthModal);
    dom.authModal.addEventListener("click", (e) => {
      if (e.target === dom.authModal) closeAuthModal();
    });
    dom.btnAuthModeSignIn.addEventListener("click", () => setAuthMode("signin"));
    dom.btnAuthModeSignUp.addEventListener("click", () => setAuthMode("signup"));
    dom.btnForgotPassword.addEventListener("click", () => setAuthMode("reset"));
    dom.btnBackToSignIn.addEventListener("click", () => setAuthMode("signin"));
    dom.authForm.addEventListener("submit", handleAuthSubmit);
    dom.authRecoveryView.addEventListener("submit", handleUpdatePassword);
    dom.btnSyncNow.addEventListener("click", async () => {
      const ok = await pushStateToCloud();
      showToast(ok ? "已同步到雲端" : "同步失敗，請稍後再試");
    });
    dom.btnSignOut.addEventListener("click", handleSignOut);
  }

  // =========================================================================
  // 11. PWA Service Worker & Home Screen Install Helper
  // =========================================================================
  let deferredInstallPrompt = null;

  function initPWA() {
    if ("serviceWorker" in navigator) {
      window.addEventListener("load", () => {
        navigator.serviceWorker.register("/sw.js").catch(() => {});
      });
    }

    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true;

    if (isStandalone || !dom.pwaInstallSection) return;

    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
    if (isIOS) {
      dom.pwaInstallSection.hidden = false;
      dom.btnPwaInstall.hidden = true;
    }

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      dom.pwaInstallSection.hidden = false;
      dom.pwaInstallHint.textContent = "將「英文小字庫」安裝到主畫面，即可全螢幕使用並支援離線溫習。";
      dom.btnPwaInstall.hidden = false;
    });

    if (dom.btnPwaInstall) {
      dom.btnPwaInstall.addEventListener("click", async () => {
        if (!deferredInstallPrompt) return;
        deferredInstallPrompt.prompt();
        const result = await deferredInstallPrompt.userChoice;
        if (result && result.outcome === "accepted") {
          dom.pwaInstallSection.hidden = true;
          showToast("已加入主畫面");
        }
        deferredInstallPrompt = null;
      });
    }

    window.addEventListener("appinstalled", () => {
      dom.pwaInstallSection.hidden = true;
      deferredInstallPrompt = null;
    });
  }

  // =========================================================================
  // 12. Bootstrap
  // =========================================================================
  function init() {
    initWords();
    renderHero();
    renderFilterPills();
    renderLibrary();
    bindEvents();
    initCloudAuth();
    initPWA();
  }

  init();
})();
