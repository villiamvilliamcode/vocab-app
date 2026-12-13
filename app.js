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
      status: "all", // "all" | "learning" | "mastered" | "wrong" | "highfreq"
      sort: "newest", // "newest" | "az"
      topic: "all",
      pos: "all",
    },
    visibleLimit: PAGE_SIZE,
    expandedIds: new Set(),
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
      },
      filtersOpen: true,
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
      } else if (w.mastered || w.correctCount > 0 || w.wrongCount > 0) {
        progressById[w.id] = {
          mastered: !!w.mastered,
          correctCount: w.correctCount || 0,
          wrongCount: w.wrongCount || 0,
        };
      }
    }

    return {
      version: 1,
      accent: state.accent,
      autoMaster: state.autoMaster,
      excludeMastered: state.quiz.filters.excludeMastered,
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
      return {
        ...item,
        mastered: !!p.mastered,
        correctCount: p.correctCount || 0,
        wrongCount: p.wrongCount || 0,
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
    btnHeroQuiz: document.getElementById("btn-hero-quiz"),
    btnHeroAdd: document.getElementById("btn-hero-add"),

    // Tabs
    tabLibrary: document.getElementById("tab-library"),
    tabAdd: document.getElementById("tab-add"),
    tabQuiz: document.getElementById("tab-quiz"),

    // Library
    searchInput: document.getElementById("search-input"),
    statusSortBar: document.getElementById("status-sort-bar"),
    topicPills: document.getElementById("topic-pills"),
    posPills: document.getElementById("pos-pills"),
    resultsMeta: document.getElementById("results-meta"),
    vocabList: document.getElementById("vocab-list"),
    btnLoadMore: document.getElementById("btn-load-more"),

    // Add Word
    photoInput: document.getElementById("photo-upload-input"),
    uploadPreviewWrap: document.getElementById("upload-preview-wrap"),
    uploadPreviewImg: document.getElementById("upload-preview-img"),
    uploadStatus: document.getElementById("upload-status"),
    ocrChipsWrap: document.getElementById("ocr-chips-wrap"),
    ocrChips: document.getElementById("ocr-chips"),
    addForm: document.getElementById("add-word-form"),
    inputTerm: document.getElementById("input-term"),
    btnLookupDict: document.getElementById("btn-lookup-dict"),
    spellSuggestionBox: document.getElementById("spell-suggestion-box"),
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

    // Quiz
    quizModeBar: document.getElementById("quiz-mode-bar"),
    btnToggleQuizFilters: document.getElementById("btn-toggle-quiz-filters"),
    quizFilterChevron: document.getElementById("quiz-filter-chevron"),
    quizFilterPanel: document.getElementById("quiz-filter-panel"),
    toggleExcludeMastered: document.getElementById("toggle-exclude-mastered"),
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
    btnQuizNext: document.getElementById("btn-quiz-next"),

    // Settings Modal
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
  function getFilteredWords() {
    const { search, status, sort, topic, pos } = state.filters;
    const q = search.trim().toLowerCase();

    const filtered = state.words.filter((w) => {
      if (status === "learning" && w.mastered) return false;
      if (status === "mastered" && !w.mastered) return false;
      if (status === "wrong" && (w.wrongCount || 0) === 0) return false;
      if (status === "highfreq" && (w.freq || 1) < 2) return false;
      if (topic !== "all" && w.topic !== topic) return false;
      if (pos !== "all" && w.pos !== pos) return false;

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

    if (sort === "az") {
      filtered.sort((a, b) => a.term.localeCompare(b.term, "en", { sensitivity: "base" }));
    } else {
      filtered.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    }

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

    // Render POS pills
    const posHtml = [
      `<button type="button" class="filter-pill ${
        state.filters.pos === "all" ? "is-active" : ""
      }" data-pos="all">全部詞性</button>`,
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

    // Update status & sort active states
    dom.statusSortBar.querySelectorAll("[data-status]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.status === state.filters.status);
    });
    dom.statusSortBar.querySelectorAll("[data-sort]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.sort === state.filters.sort);
    });

    renderQuizFilterPills();
  }

  const TYPING_EXCLUDED_POS = new Set(["名詞片語", "片語"]);

  function isExcludedInTyping(word) {
    return TYPING_EXCLUDED_POS.has(word.pos) || word.wordType === "片語";
  }

  function renderQuizFilterPills() {
    const { topic: activeTopic, pos: activePos, excludeMastered } = state.quiz.filters;
    const isTypingMode = state.quiz.mode === "typing";
    dom.toggleExcludeMastered.checked = excludeMastered;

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

    for (const w of state.words) {
      if (excludeMastered && w.mastered) continue;
      if (isTypingMode && isExcludedInTyping(w)) continue;
      if (activePos === "all" || w.pos === activePos) {
        topicCounts.set(w.topic, (topicCounts.get(w.topic) || 0) + 1);
      }
      if (activeTopic === "all" || w.topic === activeTopic) {
        posCounts.set(w.pos, (posCounts.get(w.pos) || 0) + 1);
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

  function renderVocabCard(w) {
    const isExpanded = state.expandedIds.has(w.id);
    const hasDetails = Boolean(w.meaningEn || w.exampleEn || w.tip);
    const freqBadge =
      w.freq && w.freq >= 2
        ? `<span class="badge badge-freq">★ ×${w.freq}</span>`
        : "";
    const ipaHtml = w.ipa
      ? `<span class="vocab-ipa">${escapeHtml(w.ipa)}</span>`
      : "";

    const masteryIcon = w.mastered
      ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><polyline points="8.5 12.5 11 15 15.5 9.5"></polyline></svg>`
      : `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8"></circle></svg>`;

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

    const deleteBtnHtml = w.isCustom
      ? `<button type="button" class="btn-delete-word" data-action="delete-word" data-id="${escapeHtml(
          w.id
        )}">刪除</button>`
      : "";

    return `
      <article class="vocab-card" data-word-id="${escapeHtml(w.id)}">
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
              ${freqBadge}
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
          </div>
        </div>

        <div class="vocab-card-footer">
          ${expandTriggerHtml}
          ${deleteBtnHtml}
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

    dom.vocabList.innerHTML = shown.map(renderVocabCard).join("");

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
      if (pos !== "all" && w.pos !== pos) return false;
      return true;
    });
  }

  function updateQuizPoolLabel() {
    const pool = getQuizPool();
    const { topic, pos, excludeMastered } = state.quiz.filters;
    const parts = [];
    if (topic !== "all") parts.push(topic);
    if (pos !== "all") parts.push(pos);
    if (excludeMastered) parts.push("未掌握");
    const scopeName = parts.length > 0 ? parts.join(" · ") : "全部詞彙";
    dom.quizPoolLabel.textContent = `範圍：${scopeName} (${pool.length})`;
    dom.quizSessionScore.textContent = `本次測驗：${state.quiz.sessionCorrect} / ${state.quiz.sessionTotal}`;
  }

  function pickWeightedWord(pool) {
    const recentSet = new Set(state.quiz.recentIds);
    const candidates = pool.filter((w) => !recentSet.has(w.id));
    const source = candidates.length > 0 ? candidates : pool;

    // Weight unmastered and previously wrong words higher
    const weights = source.map((w) => {
      let weight = w.mastered ? 1 : 4;
      if ((w.wrongCount || 0) > (w.correctCount || 0)) weight += 4;
      if ((w.freq || 1) >= 2) weight += 1;
      return weight;
    });

    const totalWeight = weights.reduce((sum, x) => sum + x, 0);
    let r = Math.random() * totalWeight;
    for (let i = 0; i < source.length; i++) {
      r -= weights[i];
      if (r <= 0) return source[i];
    }
    return source[source.length - 1];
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

  function buildClozeHtml(word) {
    const cleanTerm = word.term.replace(/\s*\([^)]*\)/g, "").trim();
    const example = (word.exampleEn || "").trim();
    if (example) {
      // Match exact phrase or inflected stem
      const parts = cleanTerm.split(/\s+/).filter(Boolean);
      const pattern =
        parts.length === 1 && cleanTerm.length >= 5
          ? `\\b${escapeRegex(cleanTerm.slice(0, -1))}[a-zA-Z'-]*\\b`
          : `\\b${parts.map(escapeRegex).join("[\\s-]+")}[a-zA-Z]*\\b`;
      const regex = new RegExp(pattern, "i");
      if (regex.test(example)) {
        const safeExample = escapeHtml(example);
        const blanked = safeExample.replace(
          new RegExp(pattern, "i"),
          '<span class="cloze-blank">______</span>'
        );
        return { html: blanked, isSentence: true };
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
      .replace(/[-–—]/g, " ")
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
        ${
          currentWord.freq >= 2
            ? `<span class="badge badge-freq">★ ×${currentWord.freq}</span>`
            : ""
        }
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
        <div>
          <span class="quiz-feedback-lead">${
            isCorrect
              ? `答啱！${escapeHtml(currentWord.term)} — `
              : `答錯了！正確答案是 ${escapeHtml(currentWord.term)}。`
          }</span>
          ${zhSummary ? `<span>${escapeHtml(zhSummary)}</span>` : ""}
          ${
            detailSentence
              ? `<span class="quiz-feedback-en">${escapeHtml(detailSentence)}</span>`
              : ""
          }
          ${tipNote ? `<span>${escapeHtml(tipNote)}</span>` : ""}
          ${autoMasterNote}
        </div>
        <div class="quiz-feedback-actions">
          <button type="button" class="btn-feedback-mini" data-feedback-action="speak">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
              <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
            </svg>
            <span>聽發音</span>
          </button>
          <button type="button" class="btn-feedback-mini ${
            currentWord.mastered ? "is-mastered" : ""
          }" data-feedback-action="toggle-mastery">
            <span>${currentWord.mastered ? "已掌握 ✓" : "標記已掌握"}</span>
          </button>
        </div>
      `;
      dom.quizFeedback.hidden = false;
      dom.btnQuizNext.hidden = false;
    } else {
      dom.quizFeedback.hidden = true;
      dom.btnQuizNext.hidden = true;
    }
  }

  function recordQuizResult(isCorrect) {
    const target = state.quiz.currentWord;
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
    }

    saveState();
    renderHero();
    renderQuizFilterPills();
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
  // 8. Add Word: Free In-Browser OCR (Tesseract.js) + Free Dictionary API
  // =========================================================================
  const OCR_STOPWORDS = new Set([
    "the", "and", "for", "that", "this", "with", "from", "have", "were", "been",
    "they", "their", "there", "which", "about", "would", "could", "should",
    "into", "over", "after", "before", "under", "between", "through", "where",
    "when", "what", "while", "also", "more", "most", "some", "such", "than",
    "then", "them", "these", "those", "very", "just", "only", "even", "much",
    "many", "other", "your", "ours", "here", "will", "does", "done", "make",
  ]);

  const POS_EN_TO_ZH = {
    noun: "名詞",
    verb: "動詞",
    adjective: "形容詞",
    adverb: "副詞",
    phrase: "片語",
    idiom: "片語",
  };

  function extractCandidateWords(rawText) {
    const matches = rawText.match(/[A-Za-z][A-Za-z'-]{2,}/g) || [];
    const seen = new Set();
    const results = [];

    for (const raw of matches) {
      const cleaned = raw.replace(/^['-]+|['-]+$/g, "");
      const lower = cleaned.toLowerCase();
      if (cleaned.length < 4 || OCR_STOPWORDS.has(lower) || seen.has(lower)) {
        continue;
      }
      seen.add(lower);
      results.push(cleaned);
      if (results.length >= 24) break;
    }
    return results;
  }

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
      keywords: /\b(art|artist|music|film|movie|cinema|book|literat|fashion|style|aesthetic|beaut|design|taste|cultur|leisure|food|fruit|vegetable|edible|eat|eating|dish|meal|cook|cooking|recipe|salad|drink|coffee|tea|cuisine|flavor|flavour|kitchen|travel|creativ|writ|novel|poem|poetry|museum|theater|theatre|architect|luxury|trend|decor|craft|drama|genre|critic|clothing|wear|sport|game|hobby|garden|household|lifestyle)\w*/gi,
    },
    {
      topic: "科學、健康與風險",
      keywords: /\b(scien|health|medic|disease|illness|biolog|botan|plant|tree|nutri|vitamin|brain|neuro|climate|nature|natural|environ|risk|disaster|virus|pandem|energy|physic|planet|carbon|research|species|body|gene|genetic|doctor|drug|patient|ecology|weather|ecosystem|catastroph|toxic|immune|chemical|organ|symptom|therapy)\w*/gi,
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
      if (/[藝術文學電影音樂美學時尚文化果蔬食飲茶咖啡菜煮烹生活]/.test(meaningZh)) return "文化、藝術與生活";
      if (/[科學醫療健康氣候環境生物風險植物疾病]/.test(meaningZh)) return "科學、健康與風險";
    }

    return bestTopic;
  }

  async function translateToTraditionalChinese(text, isSingleTerm = false) {
    if (!text) return "";
    // Primary: Google Translate bilingual dictionary + neural endpoint (prefer zh-HK, fallback zh-TW)
    for (const targetLang of ["zh-HK", "zh-TW"]) {
      try {
        const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=${targetLang}&dt=t&dt=bd&q=${encodeURIComponent(
          text
        )}`;
        const res = await fetch(url);
        if (!res.ok) continue;
        const data = await res.json();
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
        if (Array.isArray(data[0])) {
          const joined = data[0]
            .map((seg) => (Array.isArray(seg) ? seg[0] : ""))
            .join("")
            .trim();
          if (joined && joined.toLowerCase() !== text.trim().toLowerCase()) {
            return joined;
          }
        }
      } catch {
        // Try next language / fallback
      }
    }

    // Fallback: MyMemory
    try {
      const res = await fetch(
        `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=en|zh-TW`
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

  function stripHtmlTags(html) {
    if (!html) return "";
    const tmp = document.createElement("div");
    tmp.innerHTML = String(html);
    return (tmp.textContent || tmp.innerText || "").replace(/\s+/g, " ").trim();
  }

  function levenshteinDistance(a, b) {
    const s = a.toLowerCase();
    const t = b.toLowerCase();
    const m = s.length;
    const n = t.length;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = s[i - 1] === t[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      }
    }
    return dp[m][n];
  }

  async function suggestSpelling(word) {
    const clean = word.trim().toLowerCase();
    if (!clean || clean.includes(" ") || clean.length < 3) return [];
    try {
      const [sugRes, slRes] = await Promise.all([
        fetch(`https://api.datamuse.com/sug?s=${encodeURIComponent(clean)}&max=5`).catch(() => null),
        fetch(`https://api.datamuse.com/words?sl=${encodeURIComponent(clean)}&max=6`).catch(() => null),
      ]);

      const candidates = [];
      for (const res of [sugRes, slRes]) {
        if (res && res.ok) {
          const list = await res.json();
          if (Array.isArray(list)) {
            for (const item of list) {
              const w = item && item.word ? String(item.word).trim() : "";
              if (w && w.toLowerCase() !== clean && /^[a-z-]+$/i.test(w)) {
                candidates.push(w);
              }
            }
          }
        }
      }

      const unique = Array.from(new Set(candidates.map((w) => w.toLowerCase())));
      return unique
        .map((w) => ({ word: w, dist: levenshteinDistance(clean, w) }))
        .filter((item) => item.dist <= Math.max(2, Math.floor(clean.length * 0.35)))
        .sort((a, b) => a.dist - b.dist)
        .slice(0, 3)
        .map((item) => item.word);
    } catch {
      return [];
    }
  }

  async function fetchWiktionaryEntry(word) {
    const variants = Array.from(new Set([word.trim(), word.trim().toLowerCase()])).filter(Boolean);
    for (const v of variants) {
      try {
        const res = await fetch(
          `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(v)}`
        );
        if (!res.ok) continue;
        const data = await res.json();
        const enList = Array.isArray(data && data.en) ? data.en : [];
        if (enList.length === 0) continue;

        let posZh = "";
        let defEn = "";
        let exampleEn = "";

        for (const section of enList) {
          const secPos = section.partOfSpeech ? section.partOfSpeech.toLowerCase() : "";
          if (!posZh && POS_EN_TO_ZH[secPos]) {
            posZh = POS_EN_TO_ZH[secPos];
          }
          const defs = Array.isArray(section.definitions) ? section.definitions : [];
          for (const d of defs) {
            const cleanDef = stripHtmlTags(d.definition);
            if (!defEn && cleanDef) defEn = cleanDef;

            if (!exampleEn && Array.isArray(d.parsedExamples) && d.parsedExamples.length > 0) {
              const ex = stripHtmlTags(d.parsedExamples[0].example);
              if (ex && ex.length <= 220) exampleEn = ex;
            }
            if (!exampleEn && Array.isArray(d.examples) && d.examples.length > 0) {
              const ex = stripHtmlTags(d.examples[0]);
              if (ex && ex.length <= 220) exampleEn = ex;
            }
          }
        }

        return { found: Boolean(defEn || exampleEn), posZh, defEn, exampleEn };
      } catch {
        // Continue to next variant
      }
    }
    return { found: false, posZh: "", defEn: "", exampleEn: "" };
  }

  async function fetchRealUsageTip(word, posZh, dictSynonyms = []) {
    const clean = word.trim().toLowerCase();
    const parts = [];

    // 1. Real collocations from Datamuse (single words)
    if (!clean.includes(" ")) {
      try {
        let queryParam = "";
        let formatter = null;
        if (posZh === "名詞") {
          queryParam = `rel_jjb=${encodeURIComponent(clean)}&max=4`;
          formatter = (w) => `${w} ${clean}`;
        } else if (posZh === "形容詞") {
          queryParam = `rel_jja=${encodeURIComponent(clean)}&max=4`;
          formatter = (w) => `${clean} ${w}`;
        }

        if (queryParam) {
          const res = await fetch(`https://api.datamuse.com/words?${queryParam}`);
          if (res.ok) {
            const list = await res.json();
            const collocs = (Array.isArray(list) ? list : [])
              .map((x) => x && x.word)
              .filter((w) => w && /^[a-z-]+$/i.test(w))
              .slice(0, 3)
              .map(formatter);
            if (collocs.length > 0) {
              parts.push(`常見搭配：${collocs.join(" · ")}`);
            }
          }
        }
      } catch {
        // Ignore network errors
      }
    }

    // 2. Real synonyms from dictionary (or Datamuse fallback)
    let syns = dictSynonyms.filter((s) => s && s.toLowerCase() !== clean).slice(0, 4);
    if (syns.length === 0 && !clean.includes(" ")) {
      try {
        const res = await fetch(
          `https://api.datamuse.com/words?rel_syn=${encodeURIComponent(clean)}&max=4`
        );
        if (res.ok) {
          const list = await res.json();
          syns = (Array.isArray(list) ? list : [])
            .map((x) => x && x.word)
            .filter((w) => w && w.toLowerCase() !== clean)
            .slice(0, 4);
        }
      } catch {
        // Ignore network errors
      }
    }

    if (syns.length > 0) {
      parts.push(`同義／相關詞：${syns.join(", ")}`);
    }

    return parts.join(" ｜ ");
  }

  function renderSpellSuggestions(originalTerm, suggestions) {
    if (!suggestions || suggestions.length === 0) {
      dom.spellSuggestionBox.hidden = true;
      dom.spellSuggestionBox.innerHTML = "";
      return;
    }

    dom.spellSuggestionBox.innerHTML = `
      <span>找不到「${escapeHtml(originalTerm)}」，你是不是想輸入：</span>
      ${suggestions
        .map(
          (s) =>
            `<button type="button" class="spell-chip" data-spell-fix="${escapeHtml(
              s
            )}">${escapeHtml(s)}</button>`
        )
        .join("")}
    `;
    dom.spellSuggestionBox.hidden = false;
  }

  async function fetchWordMetadata(termInput, options = {}) {
    const cleanWord = termInput.trim().replace(/\s*\([^)]*\)/g, "");
    const [dictRes, wikiData] = await Promise.all([
      fetch(
        `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(cleanWord)}`
      ).catch(() => null),
      fetchWiktionaryEntry(cleanWord),
    ]);

    let ipa = "";
    let posZh = "";
    let defEn = "";
    let exampleEn = "";
    let dictSynonyms = [];
    let foundInDict = false;

    if (dictRes && dictRes.ok) {
      const entries = await dictRes.json();
      const entry = Array.isArray(entries) ? entries[0] : null;
      if (entry) {
        foundInDict = true;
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
        posZh = POS_EN_TO_ZH[posEn] || "";

        if (Array.isArray(entry.meanings)) {
          for (const m of entry.meanings) {
            if (!m) continue;
            if (Array.isArray(m.synonyms) && m.synonyms.length > 0) {
              dictSynonyms.push(...m.synonyms);
            }
            if (!Array.isArray(m.definitions)) continue;
            for (const d of m.definitions) {
              if (!defEn && d && d.definition) defEn = d.definition;
              if (!exampleEn && d && d.example) exampleEn = d.example;
            }
          }
        }
      }
    }

    // Merge Wiktionary results when dictionaryapi.dev lacks definition, POS, or real example
    if (!defEn && wikiData.defEn) defEn = wikiData.defEn;
    if (!exampleEn && wikiData.exampleEn) exampleEn = wikiData.exampleEn;
    if (!posZh && wikiData.posZh) posZh = wikiData.posZh;
    if (!posZh) posZh = cleanWord.includes(" ") ? "片語" : "名詞";

    const foundAnyDictionary = foundInDict || wikiData.found;

    // If neither dictionary recognized the word, check for spelling typos
    if (!foundAnyDictionary) {
      const suggestions = await suggestSpelling(cleanWord);
      if (options.autoCorrect && suggestions.length > 0) {
        const best = suggestions[0];
        const correctedMeta = await fetchWordMetadata(best, { autoCorrect: false });
        if (correctedMeta.foundInDictionary) {
          return { ...correctedMeta, correctedFrom: cleanWord };
        }
      }
      const fallbackZh = await translateToTraditionalChinese(cleanWord, true);
      const topic = inferEstablishedTopic(cleanWord, "", fallbackZh, "");
      return {
        cleanWord,
        foundInDictionary: false,
        suggestions,
        ipa: "",
        posZh,
        topic,
        meaningZh: fallbackZh,
        meaningEn: "",
        exampleEn: "",
        exampleZh: "",
        tip: "",
      };
    }

    const [wordZh, exampleZh, realTip] = await Promise.all([
      translateToTraditionalChinese(cleanWord, true),
      exampleEn ? translateToTraditionalChinese(exampleEn, false) : Promise.resolve(""),
      fetchRealUsageTip(cleanWord, posZh, Array.from(new Set(dictSynonyms))),
    ]);

    let finalZh = wordZh;
    if (!finalZh && defEn) {
      finalZh = await translateToTraditionalChinese(defEn, false);
    }

    const topic = inferEstablishedTopic(cleanWord, defEn, finalZh, exampleEn);

    return {
      cleanWord,
      foundInDictionary: true,
      suggestions: [],
      ipa,
      posZh,
      topic,
      meaningZh: finalZh,
      meaningEn: defEn,
      exampleEn,
      exampleZh,
      tip: realTip,
    };
  }

  async function lookupEnglishDictionary(termInput) {
    const cleanWord = termInput.trim().replace(/\s*\([^)]*\)/g, "");
    if (!cleanWord) {
      showToast("請先輸入英文詞彙");
      return;
    }

    dom.btnLookupDict.disabled = true;
    dom.btnLookupDict.textContent = "查詢中...";
    renderSpellSuggestions("", []);

    try {
      const meta = await fetchWordMetadata(cleanWord);

      if (!meta.foundInDictionary && meta.suggestions && meta.suggestions.length > 0) {
        renderSpellSuggestions(cleanWord, meta.suggestions);
        showToast(`找不到「${cleanWord}」，請確認拼字或點選上方建議`);
        return;
      }

      if (!meta.meaningEn && !meta.meaningZh) {
        showToast(`找不到「${cleanWord}」的資料，可直接手動輸入`);
        return;
      }

      dom.inputTerm.value = meta.cleanWord;
      dom.inputIpa.value = meta.ipa || "";
      dom.inputPos.value = meta.posZh || "";
      dom.inputTopic.value = meta.topic || "";
      if (meta.meaningZh) dom.inputMeaningZh.value = meta.meaningZh;
      dom.inputMeaningEn.value = meta.meaningEn || "";
      dom.inputExampleEn.value = meta.exampleEn || "";
      dom.inputTip.value = meta.tip || "";

      showToast(
        meta.meaningZh
          ? `已自動填入「${meta.cleanWord}」（分類：${meta.topic}）`
          : `已查到「${meta.cleanWord}」的英文釋義，請補上中文意思`
      );
    } catch (err) {
      console.error("Dictionary lookup failed:", err);
      showToast("查字典失敗，請檢查網絡連線");
    } finally {
      dom.btnLookupDict.disabled = false;
      dom.btnLookupDict.textContent = "查字典";
    }
  }

  async function extractVocabFromPhoto(file) {
    const reader = new FileReader();
    reader.onload = () => {
      dom.uploadPreviewImg.src = String(reader.result || "");
      dom.uploadPreviewWrap.hidden = false;
    };
    reader.readAsDataURL(file);

    dom.ocrChipsWrap.hidden = true;
    dom.ocrChips.innerHTML = "";

    if (!window.Tesseract || typeof window.Tesseract.recognize !== "function") {
      dom.uploadStatus.textContent =
        "未能載入離線 OCR 模組，請確認網絡連線後重試，或直接手動輸入詞彙。";
      return;
    }

    dom.uploadStatus.textContent = "正在辨識圖片中的英文文字... 0%";

    try {
      const result = await window.Tesseract.recognize(file, "eng", {
        logger: (m) => {
          if (m && m.status === "recognizing text" && typeof m.progress === "number") {
            const pct = Math.round(m.progress * 100);
            dom.uploadStatus.textContent = `正在辨識圖片中的英文文字... ${pct}%`;
          }
        },
      });

      const rawText = (result && result.data && result.data.text) || "";
      const words = extractCandidateWords(rawText);

      if (words.length === 0) {
        dom.uploadStatus.textContent =
          "圖片中未偵測到清晰的英文生字，請換一張較清晰的圖片或直接手動輸入。";
        return;
      }

      dom.uploadStatus.textContent = `辨識完成！找到 ${words.length} 個英文詞彙：`;
      dom.ocrChips.innerHTML = words
        .map(
          (w) =>
            `<button type="button" class="ocr-chip" data-ocr-word="${escapeHtml(
              w
            )}">${escapeHtml(w)}</button>`
        )
        .join("");
      dom.ocrChipsWrap.hidden = false;
    } catch (err) {
      console.error("OCR error:", err);
      dom.uploadStatus.textContent = "圖片辨識失敗，請換一張圖片或直接手動輸入。";
    }
  }

  async function handleAddWordSubmit(event) {
    event.preventDefault();

    const term = dom.inputTerm.value.trim();
    const meaningZh = dom.inputMeaningZh.value.trim();
    if (!term || !meaningZh) {
      showToast("請填寫英文詞彙及中文意思");
      return;
    }

    const submitBtn = dom.addForm.querySelector('button[type="submit"]');
    let ipa = dom.inputIpa.value.trim();
    let pos = dom.inputPos.value.trim();
    let meaningEn = dom.inputMeaningEn.value.trim();
    let exampleEn = dom.inputExampleEn.value.trim();
    let exampleZh = "";
    let tip = dom.inputTip.value.trim();
    let topic = dom.inputTopic.value.trim();

    const needsAutoUsage = !exampleEn || !tip || !meaningEn || !ipa || !pos || !topic;

    if (needsAutoUsage) {
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = "正在查詢真實例句與用法...";
      }
      try {
        const meta = await fetchWordMetadata(term);

        // If the word isn't found and we have a likely spelling correction, warn once before saving
        if (
          !meta.foundInDictionary &&
          meta.suggestions &&
          meta.suggestions.length > 0 &&
          dom.addForm.dataset.confirmedTypo !== term.toLowerCase()
        ) {
          dom.addForm.dataset.confirmedTypo = term.toLowerCase();
          renderSpellSuggestions(term, meta.suggestions);
          showToast(`拼字可能有誤：點選上方建議修正，或再按一次「加入字庫」強制儲存`);
          return;
        }

        if (!ipa) ipa = meta.ipa;
        if (!pos) pos = meta.posZh;
        if (!meaningEn) meaningEn = meta.meaningEn;
        if (!exampleEn) {
          exampleEn = meta.exampleEn;
          exampleZh = meta.exampleZh;
        } else {
          exampleZh = await translateToTraditionalChinese(exampleEn, false);
        }
        if (!topic) topic = meta.topic;
        if (!tip) tip = meta.tip;
      } catch {
        pos = pos || (term.includes(" ") ? "片語" : "名詞");
        topic = topic || inferEstablishedTopic(term, meaningEn, meaningZh, exampleEn);
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = "加入字庫";
        }
      }
    } else if (exampleEn) {
      exampleZh = await translateToTraditionalChinese(exampleEn, false);
    }

    delete dom.addForm.dataset.confirmedTypo;
    renderSpellSuggestions("", []);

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
    dom.uploadPreviewWrap.hidden = true;
    dom.photoInput.value = "";

    switchTab("library");
    showToast(`已加入「${term}」並自動生成用法同例句`);
  }

  async function handleBatchImport() {
    const raw = dom.inputBatchPaste.value.trim();
    if (!raw) {
      showToast("請先貼上至少一行詞彙");
      return;
    }

    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return;

    dom.btnBatchImport.disabled = true;
    const added = [];

    try {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        dom.btnBatchImport.textContent = `正在查詢並生成例句 (${i + 1} / ${lines.length})...`;

        const sepMatch = line.match(/^(.+?)\s*(?:—|–|-|:|：|\t)\s*(.+)$/);
        let term = "";
        let customZh = "";

        if (sepMatch) {
          term = sepMatch[1].trim();
          customZh = sepMatch[2].trim();
        } else {
          term = line.replace(/^[-•*\d.)\s]+/, "").trim();
        }

        if (!term) continue;
        const meta = await fetchWordMetadata(term, { autoCorrect: true });
        const finalTerm = meta.cleanWord || term;
        const pos = meta.posZh || (finalTerm.includes(" ") ? "片語" : "名詞");
        const meaningZh = customZh || meta.meaningZh || "（待補充中文意思）";
        const topic = inferEstablishedTopic(finalTerm, meta.meaningEn, meaningZh, meta.exampleEn);
        const isPhrase = finalTerm.includes(" ") || pos === "片語" || pos === "名詞片語";

        added.push({
          id: `custom-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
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
          tip: meta.tip || "",
          freq: 1,
          mastered: false,
          correctCount: 0,
          wrongCount: 0,
          createdAt: Date.now() + i,
          isCustom: true,
        });
      }

      if (added.length === 0) {
        showToast("未找到可匯入的詞彙");
        return;
      }

      state.words = [...added.reverse(), ...state.words];
      state.filters.status = "all";
      state.filters.topic = "all";
      state.filters.pos = "all";
      state.filters.sort = "newest";
      state.visibleLimit = PAGE_SIZE;

      saveState();
      renderHero();
      renderFilterPills();
      renderLibrary();

      dom.inputBatchPaste.value = "";
      switchTab("library");
      showToast(`已批次加入 ${added.length} 個詞彙`);
    } finally {
      dom.btnBatchImport.disabled = false;
      dom.btnBatchImport.textContent = "批次加入字庫";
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
      renderHero();
      renderFilterPills();
      renderLibrary();
      updateQuizPoolLabel();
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

    dom.btnHeroQuiz.addEventListener("click", () => {
      switchTab("quiz");
      loadNextQuizQuestion();
    });

    dom.btnHeroAdd.addEventListener("click", () => {
      switchTab("add");
    });

    // Tab radio change
    dom.tabQuiz.addEventListener("change", () => {
      if (dom.tabQuiz.checked) {
        if (!state.quiz.currentWord) {
          loadNextQuizQuestion();
        } else {
          updateQuizPoolLabel();
        }
      }
    });

    // Search
    dom.searchInput.addEventListener("input", (e) => {
      state.filters.search = e.target.value;
      state.visibleLimit = PAGE_SIZE;
      renderLibrary();
    });

    // Status & Sort pills
    dom.statusSortBar.addEventListener("click", (e) => {
      const btn = e.target.closest(".filter-pill");
      if (!btn) return;
      if (btn.dataset.status) {
        state.filters.status = btn.dataset.status;
      } else if (btn.dataset.sort) {
        state.filters.sort = btn.dataset.sort;
      }
      state.visibleLimit = PAGE_SIZE;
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
        renderLibrary();
        showToast(word.mastered ? `已標記「${word.term}」為已掌握` : `已取消「${word.term}」的已掌握狀態`);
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
      dom.quizFilterChevron.innerHTML = state.quiz.filtersOpen
        ? '<polyline points="18 15 12 9 6 15"></polyline>'
        : '<polyline points="6 9 12 15 18 9"></polyline>';
    });

    dom.toggleExcludeMastered.addEventListener("change", (e) => {
      state.quiz.filters.excludeMastered = e.target.checked;
      state.quiz.recentIds = [];
      saveState();
      renderQuizFilterPills();
      loadNextQuizQuestion();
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
      const word = state.quiz.currentWord;

      if (action === "speak") {
        speakTerm(word.term, btn);
      } else if (action === "toggle-mastery") {
        word.mastered = !word.mastered;
        state.quiz.justAutoMastered = false;
        saveState();
        renderHero();
        renderQuizFilterPills();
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

    // Add Word form, dictionary lookup, spell suggestion, batch import & photo OCR
    dom.addForm.addEventListener("submit", handleAddWordSubmit);
    dom.inputTerm.addEventListener("input", () => {
      delete dom.addForm.dataset.confirmedTypo;
      renderSpellSuggestions("", []);
    });
    dom.spellSuggestionBox.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-spell-fix]");
      if (!chip) return;
      const corrected = chip.dataset.spellFix;
      dom.inputTerm.value = corrected;
      delete dom.addForm.dataset.confirmedTypo;
      renderSpellSuggestions("", []);
      lookupEnglishDictionary(corrected);
    });
    dom.btnLookupDict.addEventListener("click", () => {
      lookupEnglishDictionary(dom.inputTerm.value);
    });
    dom.ocrChips.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-ocr-word]");
      if (!chip) return;
      const word = chip.dataset.ocrWord;
      dom.inputTerm.value = word;
      lookupEnglishDictionary(word);
    });
    dom.btnBatchImport.addEventListener("click", handleBatchImport);
    dom.photoInput.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) extractVocabFromPhoto(file);
    });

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
  // 11. Bootstrap
  // =========================================================================
  function init() {
    initWords();
    renderHero();
    renderFilterPills();
    renderLibrary();
    bindEvents();
    initCloudAuth();
  }

  init();
})();
