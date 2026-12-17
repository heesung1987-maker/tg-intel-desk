(() => {
  const DEFAULT_OWNER = "heesung1987-maker";
  const DEFAULT_REPO = "tg-intel-desk";
  const WORKFLOW_FILE = "sync-telegram.yml";
  const IS_BRIDGE_HOST =
    window.location.port === "8765" ||
    window.location.hostname === "127.0.0.1" ||
    window.location.hostname === "localhost";
  const BB_BRIDGE = IS_BRIDGE_HOST ? window.location.origin : "http://127.0.0.1:8765";
  const STORAGE_KEYS = {
    owner: "tg_intel_owner",
    repo: "tg_intel_repo",
    pat: "tg_intel_pat",
    geminiKey: "tg_intel_gemini_key",
    theme: "tg_intel_theme",
  };

  const TIER_RANK = { tier0: 0, tier05: 1, tier1: 2, tier2: 3, tier3: 4 };
  const TIER_BADGE = {
    tier0: { label: "T0 HS", cls: "badge-tier0" },
    tier05: { label: "T0.5 오피니언", cls: "badge-tier05" },
    tier1: { label: "T1 핵심", cls: "badge-tier1" },
    tier2: { label: "T2 매크로", cls: "badge-tier2" },
  };

  const STANCE_BADGE = {
    dovish_rates_down: { label: "금리↓ Dovish", cls: "badge-stance-dovish" },
    hawkish_rates_up: { label: "금리↑ Hawkish", cls: "badge-stance-hawkish" },
    steepener: { label: "Steepener", cls: "badge-stance-curve" },
    flattener: { label: "Flattener", cls: "badge-stance-curve" },
    usd_bull: { label: "USD↑ 강세", cls: "badge-stance-usd_bull" },
    usd_bear: { label: "USD↓ 약세", cls: "badge-stance-usd_bear" },
  };

  const state = {
    data: null,
    signals: null,
    weeklyReports: [],
    selectedWeekIdx: 0,
    activeView: "feed", // 'feed' | 'signals' | 'weekly' | 'qa'
    flatItems: [],
    navMode: "tree",
    selected: { type: "all", l1: null, l2: null, roomId: null, label: "전체 인사이트" },
    selectedAsset: "all",
    expandedL1: new Set(),
    search: "",
    tierFilter: "all",
    periodDays: "all",
    importance: "all",
    onlyNew: false,
    onlyDelta: false,
    sort: "date",
    briefCollapsed: false,
    pollTimer: null,
    bbPollTimer: null,
    bbHealth: null,
    bbReports: [],
    bbActiveReport: null,
    qaThreads: [],
    qaActiveThread: null,
    qaMemories: [],
    qaPlaybook: null,
    qaPollTimer: null,
    qaMemoryOpen: false,
    qaRefFiles: [],
    cookTab: "morning",
    cookGroup: "ALL",
    cookMoverCat: "all_top",
    cookStrPeriod: "5D",
    cookDislocWin: "90D",
    cookDislocTenor: "10Y",
    cookDislocFilter: "ALERT",
    cookDislocChartPair: null,
    cookFxFilter: "HOT",
    cookFxSort: "z",
    cookSpFilter: "HOT",
    cookSpSort: "z",
    cookScan: null,
    cookMorningList: [],
    cookMorningActive: null,
    cookMorningPoll: null,
    cookDiagPoll: null,
    cookEventPoll: null,
    cookExprPoll: null,
  };

  const $ = (id) => document.getElementById(id);

  function inferRepoFromLocation() {
    const host = window.location.hostname || "";
    const parts = (window.location.pathname || "/").split("/").filter(Boolean);
    if (host.endsWith(".github.io")) {
      const owner = host.replace(".github.io", "");
      const repo = parts[0] || DEFAULT_REPO;
      return { owner, repo };
    }
    return { owner: DEFAULT_OWNER, repo: DEFAULT_REPO };
  }

  function getGitHubConfig() {
    const inferred = inferRepoFromLocation();
    return {
      owner: localStorage.getItem(STORAGE_KEYS.owner) || inferred.owner,
      repo: localStorage.getItem(STORAGE_KEYS.repo) || inferred.repo,
      pat: localStorage.getItem(STORAGE_KEYS.pat) || "",
      geminiKey: localStorage.getItem(STORAGE_KEYS.geminiKey) || "",
    };
  }

  function formatKstDateTime(iso) {
    if (!iso) return "-";
    try {
      const d = new Date(iso);
      return d.toLocaleString("ko-KR", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
    } catch {
      return iso;
    }
  }

  const BRAND_MASK_RE = /(?:Risk\s*&\s*Return|R\s*&\s*R|R&amp;R|리앤리)/gi;
  const MARKET_WORD_RE = /(?:텔레그램\s*시장|텔레그램\s*방들?|텔레그램\s*대화방|텔레그램\s*채널|텔레그램|Telegram)/gi;

  function maskBrand(str) {
    const s = String(str ?? "");
    if (/^https?:\/\//i.test(s.trim())) return s;
    return s.replace(BRAND_MASK_RE, "HS");
  }

  function maskMarket(str) {
    const s = maskBrand(str);
    if (/^https?:\/\//i.test(s.trim())) return s;
    return s.replace(MARKET_WORD_RE, "시장").replace(/시장\s+시장/g, "시장");
  }

  function escapeMarketHtml(str) {
    return maskMarket(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeHtml(str) {
    return maskBrand(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function roomTypeIcon(type) {
    if (type === "channel") return "📢";
    if (type === "group") return "👥";
    return "👤";
  }

  function roomTypeLabel(type) {
    if (type === "channel") return "채널";
    if (type === "group") return "그룹방";
    return "개인방";
  }

  // Theme
  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.theme) || "dark";
    applyTheme(saved);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(STORAGE_KEYS.theme, theme);
    $("themeIcon").textContent = theme === "dark" ? "☀️" : "🌙";
  }

  // Data Loading
  async function fetchOptionalJson(url) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  async function loadData(bustCache = false) {
    const q = bustCache ? `?t=${Date.now()}` : "";
    try {
      const [intelRes, signalsJson, weeklyJson] = await Promise.all([
        fetch(`data/intel.json${q}`, { cache: "no-store" }),
        fetchOptionalJson(`data/signals.json${q}`),
        fetchOptionalJson(`data/weekly_reports.json${q}`),
      ]);

      if (!intelRes.ok) throw new Error(`HTTP ${intelRes.status}`);
      const json = await intelRes.json();
      state.data = json;
      state.signals = signalsJson;
      state.weeklyReports = Array.isArray(weeklyJson) ? weeklyJson : [];
      indexFlatItems(json);

      if (state.expandedL1.size === 0 && Array.isArray(json.tree)) {
        json.tree.slice(0, 4).forEach((l1) => state.expandedL1.add(l1.id));
      }

      renderAll();
    } catch (err) {
      $("syncMeta").textContent = "데이터 로드 실패";
      $("cardsContainer").innerHTML = `
        <div class="empty-state">
          <p><strong>intel.json 데이터를 불러오지 못했습니다.</strong></p>
          <p style="margin-top:6px;font-size:13px;">${escapeHtml(err.message)}</p>
        </div>`;
    }
  }

  function indexFlatItems(data) {
    const list = [];
    (data.tree || []).forEach((l1) => {
      (l1.children || []).forEach((l2) => {
        (l2.items || []).forEach((item) => {
          list.push({
            ...item,
            _l1Id: l1.id,
            _l1Label: l1.label,
            _l2Id: l2.id,
            _l2Label: l2.label,
          });
        });
      });
    });
    state.flatItems = list;
  }

  // Filtering
  function getFilteredItems() {
    const q = state.search.trim().toLowerCase();
    const now = Date.now();
    const periodMs = state.periodDays === "all" ? null : Number(state.periodDays) * 86400 * 1000;

    let items = state.flatItems.filter((item) => {
      if (state.selected.type === "l1" && item._l1Id !== state.selected.l1) return false;
      if (state.selected.type === "l2" && (item._l1Id !== state.selected.l1 || item._l2Id !== state.selected.l2)) {
        return false;
      }
      if (state.selected.type === "room") {
        const hit = (item.sources || []).some(
          (s) => (s.room_id || s.room_name) === state.selected.roomId
        );
        if (!hit) return false;
      }

      if (state.selectedAsset !== "all") {
        if (!(item.assets || []).includes(state.selectedAsset)) return false;
      }

      const itemTier = item.tier || "tier3";
      if (state.tierFilter === "t05" && itemTier !== "tier05") return false;
      if (state.tierFilter === "t1" && itemTier !== "tier0" && itemTier !== "tier05" && itemTier !== "tier1") return false;
      if (state.tierFilter === "t2" && itemTier === "tier3") return false;

      if (state.onlyNew && !item.is_new) return false;
      if (state.onlyDelta && !item.is_delta) return false;

      if (state.importance === "high" && item.importance !== "high") return false;
      if (state.importance === "medium" && item.importance === "low") return false;

      if (periodMs && item.date) {
        const ts = new Date(`${item.date}T00:00:00+09:00`).getTime();
        if (!Number.isNaN(ts) && now - ts > periodMs + 86400 * 1000) return false;
      }

      if (q) {
        const hay = [
          item.title,
          item.summary,
          item.delta_note || "",
          ...(item.bullets || []),
          ...(item.tags || []),
          ...(item.assets || []),
          item._l1Label,
          item._l2Label,
          ...(item.sources || []).map((s) => `${s.room_name} ${s.excerpt || ""}`),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });

    const impRank = { high: 0, medium: 1, low: 2 };
    items.sort((a, b) => {
      if (state.sort === "tier") {
        const td = (TIER_RANK[a.tier || "tier3"] ?? 4) - (TIER_RANK[b.tier || "tier3"] ?? 4);
        if (td !== 0) return td;
      } else if (state.sort === "importance") {
        const d = (impRank[a.importance] ?? 1) - (impRank[b.importance] ?? 1);
        if (d !== 0) return d;
      }
      return (b.date || "").localeCompare(a.date || "") || (b.added_at || "").localeCompare(a.added_at || "");
    });

    return items;
  }

  // Rendering
  function switchDeskView(view) {
    state.activeView = view;
    document.querySelectorAll(".desk-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === view);
    });
    $("viewFeed").classList.toggle("hidden", view !== "feed");
    $("viewSignals").classList.toggle("hidden", view !== "signals");
    $("viewWeekly").classList.toggle("hidden", view !== "weekly");
    $("viewBbResearch").classList.toggle("hidden", view !== "bb");
    $("viewQa").classList.toggle("hidden", view !== "qa");
    if ($("viewCook")) $("viewCook").classList.toggle("hidden", view !== "cook");

    if (view === "signals") renderSignalsDesk();
    if (view === "weekly") renderWeeklyDesk();
    if (view === "bb") initBbDeskView();
    if (view === "qa") initQaDeskView();
    if (view === "cook") initCookDeskView();
  }

  function renderAll() {
    const data = state.data;
    if (!data) return;

    const metaParts = [`최종 업데이트 ${formatKstDateTime(data.updated_at)}`];
    if (data.last_checked_at && data.last_checked_at !== data.updated_at) {
      metaParts.push(`확인 ${formatKstDateTime(data.last_checked_at)}`);
    }
    $("syncMeta").textContent = metaParts.join(" · ");
    $("sampleBanner").classList.toggle("hidden", !data.is_sample);

    const stats = data.stats || {};
    $("statTotalItems").textContent = (stats.total_items ?? state.flatItems.length).toLocaleString();
    $("statNewItems").textContent = `+${(stats.new_items ?? 0).toLocaleString()}`;
    $("statHighItems").textContent = (stats.tier1_items ?? stats.high_items ?? 0).toLocaleString();
    $("statRooms").textContent = (stats.delta_items ?? 0).toLocaleString();

    renderBrief(data.daily_brief || []);
    renderWatchlistStrip();
    renderSidebar();
    renderCards();
    renderSignalsDesk();
    renderWeeklyDesk();
    renderSettingsRoomList(data.rooms_index || []);
    updateQaKeyBanner();
  }

  function renderBrief(briefLines) {
    const section = $("briefSection");
    if (!briefLines || !briefLines.length) {
      section.classList.add("hidden");
      return;
    }
    section.classList.remove("hidden");
    const list = $("briefList");
    list.classList.toggle("hidden", state.briefCollapsed);
    $("toggleBriefBtn").textContent = state.briefCollapsed ? "펼치기" : "접기";
    list.innerHTML = briefLines.map((line) => `<li>${escapeHtml(line)}</li>`).join("");
  }

  function renderWatchlistStrip() {
    const strip = $("watchlistStrip");
    const radar = state.signals?.consensus_radar || [];
    if (!radar.length) {
      strip.classList.add("hidden");
      return;
    }
    strip.classList.remove("hidden");

    const allChip = `
      <button class="wl-chip ${state.selectedAsset === "all" ? "active" : ""}" data-asset="all">
        전체 자산
      </button>`;

    const chips = radar
      .map(
        (r) => `
        <button class="wl-chip ${state.selectedAsset === r.asset_id ? "active" : ""}" data-asset="${escapeHtml(r.asset_id)}">
          <span>${escapeHtml(r.label)}</span>
          <span class="wl-count">${r.item_count_7d}</span>
        </button>`
      )
      .join("");

    strip.innerHTML = allChip + chips;
  }

  function renderSidebar() {
    const nav = $("treeNav");
    const isTree = state.navMode === "tree";
    $("tabTree").classList.toggle("active", isTree);
    $("tabRooms").classList.toggle("active", !isTree);
    $("treeControls").classList.toggle("hidden", !isTree);

    if (isTree) renderTopicTree(nav);
    else renderRoomList(nav);
  }

  function renderTopicTree(nav) {
    const tree = state.data?.tree || [];
    if (!tree.length) {
      nav.innerHTML = `<div class="empty-state" style="padding:24px;">아직 수집된 트리가 없습니다.</div>`;
      return;
    }

    nav.innerHTML = tree
      .map((l1) => {
        const isOpen = state.expandedL1.has(l1.id);
        const l1Count = (l1.children || []).reduce((acc, c) => acc + (c.items || []).length, 0);
        const l1HasNew = (l1.children || []).some((c) => (c.items || []).some((i) => i.is_new));
        const isL1Active = state.selected.type === "l1" && state.selected.l1 === l1.id;

        const childrenHtml = isOpen
          ? `<div class="tree-children">
              ${(l1.children || [])
                .map((l2) => {
                  const cnt = (l2.items || []).length;
                  const hasNew = (l2.items || []).some((i) => i.is_new);
                  const isL2Active =
                    state.selected.type === "l2" &&
                    state.selected.l1 === l1.id &&
                    state.selected.l2 === l2.id;
                  return `
                    <div class="tree-node-row tree-l2-row ${isL2Active ? "active" : ""}"
                         data-action="select-l2"
                         data-l1="${escapeHtml(l1.id)}"
                         data-l2="${escapeHtml(l2.id)}"
                         data-label="${escapeHtml(`${l1.label} > ${l2.label}`)}">
                      <span class="tree-label">${escapeHtml(l2.label)}</span>
                      <span class="tree-badges">
                        ${hasNew ? `<span class="new-dot" title="신규 항목 있음"></span>` : ""}
                        <span class="count-pill">${cnt}</span>
                      </span>
                    </div>`;
                })
                .join("")}
            </div>`
          : "";

        return `
          <div class="tree-l1">
            <div class="tree-node-row ${isL1Active ? "active" : ""}"
                 data-action="select-l1"
                 data-l1="${escapeHtml(l1.id)}"
                 data-label="${escapeHtml(l1.label)}">
              <span class="tree-caret ${isOpen ? "open" : ""}"
                    data-action="toggle-l1"
                    data-l1="${escapeHtml(l1.id)}">▶</span>
              <span class="tree-label">${escapeHtml(l1.label)}</span>
              <span class="tree-badges">
                ${l1HasNew ? `<span class="new-dot" title="신규 항목 있음"></span>` : ""}
                <span class="count-pill">${l1Count}</span>
              </span>
            </div>
            ${childrenHtml}
          </div>`;
      })
      .join("");
  }

  function renderRoomList(nav) {
    const rooms = (state.data?.rooms_index || []).filter((r) => r.item_count > 0);
    if (!rooms.length) {
      nav.innerHTML = `<div class="empty-state" style="padding:24px;">정리된 대화방이 없습니다.</div>`;
      return;
    }

    const groups = { tier0: [], tier05: [], tier1: [], tier2: [], tier3: [] };
    rooms.forEach((r) => {
      const t = r.tier || "tier3";
      (groups[t] || groups.tier3).push(r);
    });

    const tierLabels = {
      tier0: "⭐ Tier 0 · HS 최신 주차",
      tier05: "✨ Tier 0.5 · 핵심 오피니언",
      tier1: "🏦 Tier 1 · 핵심 채권·FX·매크로",
      tier2: "🌐 Tier 2 · 글로벌 전략·외신",
      tier3: "💬 Tier 3 · 일반 채널",
    };

    const allRow = `
      <div class="tree-node-row ${state.selected.type === "all" ? "active" : ""}" data-action="select-all">
        <span class="tree-label">📋 전체 대화방 보기</span>
        <span class="count-pill">${state.flatItems.length}</span>
      </div>`;

    const sections = ["tier0", "tier05", "tier1", "tier2", "tier3"]
      .filter((t) => groups[t].length > 0)
      .map((t) => {
        const rows = groups[t]
          .map((r) => {
            const rid = r.id || r.name;
            const active = state.selected.type === "room" && state.selected.roomId === rid;
            return `
              <div class="tree-node-row ${active ? "active" : ""}"
                   data-action="select-room"
                   data-room-id="${escapeHtml(rid)}"
                   data-label="${escapeHtml(`${roomTypeIcon(r.type)} ${r.name}`)}">
                <span class="tree-label">${roomTypeIcon(r.type)} ${escapeHtml(r.name)}</span>
                <span class="tree-badges">
                  ${r.new_count > 0 ? `<span class="new-dot"></span>` : ""}
                  <span class="count-pill">${r.item_count}</span>
                </span>
              </div>`;
          })
          .join("");
        return `<div class="room-group-title">${tierLabels[t]} (${groups[t].length})</div>${rows}`;
      })
      .join("");

    nav.innerHTML = allRow + sections;
  }

  function renderCards() {
    const items = getFilteredItems();
    const assetSuffix =
      state.selectedAsset !== "all"
        ? ` · [${
            (state.signals?.consensus_radar || []).find((r) => r.asset_id === state.selectedAsset)?.label ||
            state.selectedAsset
          }]`
        : "";
    $("breadcrumb").textContent = maskBrand(`${state.selected.label}${assetSuffix}`);
    $("resultCount").textContent = `${items.length}건`;

    const container = $("cardsContainer");
    if (!items.length) {
      container.innerHTML = `
        <div class="empty-state">
          <p><strong>조건에 맞는 인사이트가 없습니다.</strong></p>
          <p style="margin-top:6px;font-size:13px;">필터(티어/자산/기간)를 완화하거나 다른 트리 노드를 선택해 보세요.</p>
        </div>`;
      return;
    }

    container.innerHTML = items
      .map((item) => {
        const tierInfo = TIER_BADGE[item.tier];
        const stanceInfo = STANCE_BADGE[item.stance];

        const bulletsHtml = (item.bullets || []).length
          ? `<ul class="card-bullets">${item.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>`
          : "";

        const deltaHtml =
          item.is_delta && item.delta_note
            ? `<div class="delta-callout"><strong>🔄 변화(Delta):</strong> ${escapeHtml(item.delta_note)}</div>`
            : "";

        const tagsHtml = (item.tags || []).length
          ? `<div class="card-tags">${item.tags
              .map((t) => `<button class="tag-chip" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`)
              .join("")}</div>`
          : "";

        const sources = item.sources || [];
        const hasExcerpts = sources.some((s) => s.excerpt);
        const sourcePills = sources
          .map((s) => {
            const label = `${roomTypeIcon(s.room_type)} ${escapeHtml(s.room_name)}`;
            return s.link
              ? `<a href="${escapeHtml(s.link)}" target="_blank" rel="noopener" class="source-pill">${label} ↗</a>`
              : `<span class="source-pill">${label}</span>`;
          })
          .join("");

        const excerptsHtml = hasExcerpts
          ? `<div class="excerpts-box hidden" id="excerpt-${escapeHtml(item.id)}">
              ${sources
                .filter((s) => s.excerpt)
                .map(
                  (s) =>
                    `<div class="excerpt-item"><strong>${escapeHtml(s.room_name)}:</strong> ${escapeHtml(
                      s.excerpt
                    )}</div>`
                )
                .join("")}
            </div>`
          : "";

        return `
          <article class="intel-card ${item.is_new ? "is-new" : ""}">
            <div class="card-top">
              <div class="card-path">
                <span>${escapeHtml(item._l1Label)}</span>
                <span class="sep">›</span>
                <span>${escapeHtml(item._l2Label)}</span>
                ${tierInfo ? `<span class="badge ${tierInfo.cls}">${tierInfo.label}</span>` : ""}
                <span class="badge badge-${escapeHtml(item.importance)}">${escapeHtml(item.importance)}</span>
                ${stanceInfo ? `<span class="badge ${stanceInfo.cls}">${stanceInfo.label}</span>` : ""}
                ${item.is_delta ? `<span class="badge badge-delta">DELTA</span>` : ""}
                ${item.has_media ? `<span class="badge badge-media">PDF/차트</span>` : ""}
                ${item.is_new ? `<span class="badge badge-new">NEW</span>` : ""}
              </div>
              <span class="card-date">${escapeHtml(item.date || "")}</span>
            </div>

            <h3 class="card-title">${escapeHtml(item.title)}</h3>
            <p class="card-summary">${escapeHtml(item.summary)}</p>
            ${deltaHtml}
            ${bulletsHtml}
            ${tagsHtml}

            <div class="card-sources">
              <div class="sources-row">
                <div class="source-pills">${sourcePills}</div>
                ${
                  hasExcerpts
                    ? `<button class="link-btn" data-toggle-excerpt="${escapeHtml(item.id)}">원문 발췌 보기 ▾</button>`
                    : ""
                }
              </div>
              ${excerptsHtml}
            </div>
          </article>`;
      })
      .join("");
  }

  // Signals Desk View
  function renderSignalsDesk() {
    const el = $("signalsContainer");
    const sig = state.signals;
    if (!sig) {
      el.innerHTML = `
        <div class="empty-state">
          <p><strong>FICC 시그널 데이터가 아직 생성되지 않았습니다.</strong></p>
          <p style="margin-top:6px;font-size:13px;">우측 상단 <strong>[🔄 지금 업데이트]</strong>를 1회 실행하면 교차 언급 레이더·뷰 충돌·하우스 뷰·촉매 캘린더가 자동 생성됩니다.</p>
        </div>`;
      return;
    }

    // 1. Consensus Radar
    const radarHtml = (sig.consensus_radar || [])
      .map((r) => {
        const diff = r.item_count_7d - (r.prev_count_7d || 0);
        const diffStr = diff > 0 ? `+${diff}` : `${diff}`;
        const houses = (r.tier1_rooms || []).length
          ? `${state.isOwnerLocal === false ? "Tier 0.5/1" : "Tier 0/0.5/1"}: ${r.tier1_rooms.slice(0, 3).join(", ")}`
          : "Tier 2~3 중심 언급";
        return `
          <div class="radar-card" data-jump-asset="${escapeHtml(r.asset_id)}">
            <div class="radar-top">
              <span class="radar-label">${escapeHtml(r.label)}</span>
              <span class="radar-score">Score ${r.weighted_score}</span>
            </div>
            <div class="radar-meta">
              최근 7일 <strong>${r.item_count_7d}건</strong> (${diffStr}) · 채널 <strong>${r.unique_rooms}곳</strong>
            </div>
            <div class="radar-houses" title="${escapeHtml(houses)}">${escapeHtml(houses)}</div>
          </div>`;
      })
      .join("");

    // 2. View Divergence
    const divList = sig.view_divergence || [];
    const divHtml = divList.length
      ? divList
          .map(
            (d) => `
            <div class="divergence-card">
              <div class="divergence-head">
                <span>${escapeHtml(d.asset_label)} (${escapeHtml(d.group)})</span>
                <span class="signal-sub">${escapeHtml(d.side_a.label)} (${d.side_a.count}) vs ${escapeHtml(d.side_b.label)} (${d.side_b.count})</span>
              </div>
              <div class="divergence-cols">
                <div class="divergence-col div-side-a">
                  <h4>🟢 ${escapeHtml(d.side_a.label)}</h4>
                  ${d.side_a.points
                    .map(
                      (p) => `
                      <div class="div-point">
                        <div><strong>${escapeHtml(p.title)}</strong></div>
                        <div>${escapeHtml(p.summary)}</div>
                        <div class="div-point-meta">${escapeHtml(p.room)} · ${escapeHtml(p.date)}</div>
                      </div>`
                    )
                    .join("")}
                </div>
                <div class="divergence-col div-side-b">
                  <h4>🔴 ${escapeHtml(d.side_b.label)}</h4>
                  ${d.side_b.points
                    .map(
                      (p) => `
                      <div class="div-point">
                        <div><strong>${escapeHtml(p.title)}</strong></div>
                        <div>${escapeHtml(p.summary)}</div>
                        <div class="div-point-meta">${escapeHtml(p.room)} · ${escapeHtml(p.date)}</div>
                      </div>`
                    )
                    .join("")}
                </div>
              </div>
            </div>`
          )
          .join("")
      : `<div class="signal-sub">최근 7일간 뚜렷한 양방향 뷰 충돌이 감지되지 않았습니다.</div>`;

    // 3. Thesis Delta
    const deltas = sig.thesis_deltas || [];
    const deltaHtml = deltas.length
      ? deltas
          .map(
            (d) => `
            <div class="delta-row">
              <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:4px;">
                <strong>${escapeHtml(d.title)}</strong>
                <span class="signal-sub">${escapeHtml(d.room)} · ${escapeHtml(d.date)}</span>
              </div>
              <div style="color:var(--text-muted);font-size:12.5px;">${escapeHtml(d.delta_note)}</div>
            </div>`
          )
          .join("")
      : `<div class="signal-sub">표시할 최근 Thesis Delta 항목이 없습니다.</div>`;

    // 4. Tier 0/1 House Views
    const houses = sig.house_views || [];
    const houseHtml = houses.length
      ? `<div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>채널 / 하우스</th>
                <th>대표 스탠스</th>
                <th>언급 자산</th>
                <th>최근 핵심 콜</th>
              </tr>
            </thead>
            <tbody>
              ${houses
                .map(
                  (h) => `
                  <tr>
                    <td><strong>${escapeHtml(h.room_name)}</strong><div class="signal-sub">${escapeHtml(h.tier === "tier05" ? "TIER 0.5 · 오피니언" : h.tier.toUpperCase())} · ${h.item_count}건</div></td>
                    <td>${escapeHtml(h.dominant_stance_label)}</td>
                    <td>${escapeHtml((h.assets || []).join(", ") || "-")}</td>
                    <td>${(h.highlights || []).map((x) => `• ${escapeHtml(x.title)}`).join("<br/>")}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>`
      : `<div class="signal-sub">최근 7일 내 Tier 0/0.5/1 하우스·오피니언 데이터가 없습니다.</div>`;

    // 5. Catalyst Calendar
    const catalysts = sig.catalyst_calendar || [];
    const catHtml = catalysts.length
      ? catalysts
          .map(
            (c) => `
            <div class="catalyst-row">
              <div class="catalyst-date">${escapeHtml(c.date)}<div class="signal-sub">${escapeHtml(c.region || "")}</div></div>
              <div>
                <strong>${escapeHtml(c.event)}</strong>
                <div style="color:var(--text-muted);font-size:12.5px;margin-top:2px;">${escapeHtml(c.watch_point || "")}</div>
                <div class="div-point-meta">출처: ${escapeHtml(c.source_room || "-")}</div>
              </div>
            </div>`
          )
          .join("")
      : `<div class="signal-sub">추출된 향후 2주 주요 이벤트가 없습니다.</div>`;

    el.innerHTML = `
      <section class="signal-section">
        <div class="signal-section-header">
          <h3>🔥 교차 언급 레이더 (최근 7일 · Tier 가중치)</h3>
          <span class="signal-sub">카드를 클릭하면 해당 자산 인사이트로 이동합니다</span>
        </div>
        <div class="radar-grid">${radarHtml}</div>
      </section>

      <section class="signal-section">
        <div class="signal-section-header">
          <h3>⚖️ FICC 뷰 충돌 매트릭스 (View Divergence)</h3>
          <span class="signal-sub">금리 방향 · 커브 · FX 상반된 시각 대비</span>
        </div>
        <div class="divergence-list">${divHtml}</div>
      </section>

      <section class="signal-section">
        <div class="signal-section-header">
          <h3>🏦 ${state.isOwnerLocal === false ? "Tier 0.5/1" : "Tier 0/0.5/1"} 하우스·오피니언 뷰 매트릭스</h3>
          <span class="signal-sub">핵심 오피니언 및 채권·FX·매크로 채널 7일 종합</span>
        </div>
        ${houseHtml}
      </section>

      <section class="signal-section">
        <div class="signal-section-header">
          <h3>🔄 Thesis Delta (최근 뷰 변화 · 서프라이즈)</h3>
          <span class="signal-sub">기존 컨센서스 대비 달라진 포인트</span>
        </div>
        <div class="delta-list">${deltaHtml}</div>
      </section>

      <section class="signal-section">
        <div class="signal-section-header">
          <h3>📅 향후 2주 촉매(Catalyst) 캘린더</h3>
          <span class="signal-sub">FOMC · 금통위 · BOJ · 지표 · 국채 입찰</span>
        </div>
        <div class="catalyst-list">${catHtml}</div>
      </section>
    `;
  }

  // Weekly Deep-Dive View
  function renderWeeklyDesk() {
    const container = $("weeklyContainer");
    const select = $("weeklySelect");
    const reports = state.weeklyReports || [];

    if (!reports.length) {
      select.classList.add("hidden");
      container.innerHTML = `
        <div class="empty-state">
          <p><strong>아직 생성된 주간 딥다이브 리포트가 없습니다.</strong></p>
          <p style="margin-top:6px;font-size:13px;">Phase 4 주간 리포트 모듈을 추가하면 매주 일요일 밤(및 수동 실행 시) FICC 주간 딥다이브가 자동 발행됩니다.</p>
        </div>`;
      return;
    }

    select.classList.remove("hidden");
    select.innerHTML = reports
      .map((r, idx) => `<option value="${idx}" ${idx === state.selectedWeekIdx ? "selected" : ""}>${escapeHtml(r.week_id)} (${escapeHtml(r.period)})</option>`)
      .join("");

    const r = reports[state.selectedWeekIdx] || reports[0];
    const renderList = (arr) =>
      (arr || []).length ? `<ul>${arr.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>` : `<p class="signal-sub">-</p>`;

    const matrixRows = (r.house_matrix || [])
      .map(
        (h) => `
        <tr>
          <td><strong>${escapeHtml(h.house)}</strong></td>
          <td>${escapeHtml(h.rates_view)}</td>
          <td>${escapeHtml(h.fx_view)}</td>
          <td>${escapeHtml(h.key_call)}</td>
        </tr>`
      )
      .join("");

    container.innerHTML = `
      <article class="weekly-card">
        <div>
          <h2 style="font-size:18px;margin-bottom:4px;">${escapeHtml(r.title)}</h2>
          <div class="signal-sub">${escapeHtml(r.week_id)} · ${escapeHtml(r.period)} · 분석 항목 ${r.source_count || 0}건</div>
        </div>
        <div class="weekly-block"><h3>1. Executive Summary</h3>${renderList(r.executive_summary)}</div>
        <div class="weekly-block"><h3>2. 금리 · 채권 딥다이브 (Rates)</h3>${renderList(r.rates_deep_dive)}</div>
        <div class="weekly-block"><h3>3. 외환 딥다이브 (FX)</h3>${renderList(r.fx_deep_dive)}</div>
        ${
          state.isOwnerLocal !== false && (r.rnr_highlights || []).length
            ? `<div class="weekly-block"><h3>4. HS 주간 핵심</h3>${renderList(r.rnr_highlights)}</div>`
            : ""
        }
        ${
          matrixRows
            ? `<div class="weekly-block">
                <h3>${state.isOwnerLocal !== false && (r.rnr_highlights || []).length ? "5" : "4"}. 하우스별 뷰 매트릭스</h3>
                <div class="data-table-wrap">
                  <table class="data-table">
                    <thead><tr><th>하우스</th><th>금리 뷰</th><th>FX 뷰</th><th>핵심 콜</th></tr></thead>
                    <tbody>${matrixRows}</tbody>
                  </table>
                </div>
              </div>`
            : ""
        }
        <div class="weekly-block"><h3>${state.isOwnerLocal !== false && (r.rnr_highlights || []).length ? "6" : "5"}. Thesis Delta (전주 대비 변화)</h3>${renderList(r.thesis_delta)}</div>
        <div class="weekly-block"><h3>${state.isOwnerLocal !== false && (r.rnr_highlights || []).length ? "7" : "6"}. Next Week Watch</h3>${renderList(r.next_week_watch)}</div>
      </article>
    `;
  }

  // Client-side Research Q&A (Browser -> Gemini API directly using user's localStorage key)
  function updateQaKeyBanner() {
    const cfg = getGitHubConfig();
    $("qaKeyWarning").classList.toggle("hidden", Boolean(cfg.geminiKey || state.qaBridgeReady));
  }

  function rankItemsForQuestion(question) {
    const tokens = question
      .toLowerCase()
      .split(/[\s,./?!·()]+/)
      .filter((t) => t.length >= 2);

    const scored = state.flatItems.map((it) => {
      const hay = [
        it.title,
        it.summary,
        it.delta_note || "",
        ...(it.bullets || []),
        ...(it.tags || []),
        ...(it.assets || []),
        it._l1Label,
        it._l2Label,
        ...(it.sources || []).map((s) => s.room_name),
      ]
        .join(" ")
        .toLowerCase();

      let score = 0;
      tokens.forEach((tok) => {
        if (hay.includes(tok)) score += 3;
      });
      if (it.tier === "tier0") score += 5;
      else if (it.tier === "tier05") score += 4.5;
      else if (it.tier === "tier1") score += 3;
      else if (it.tier === "tier2") score += 1.5;
      if (it.is_delta) score += 1;
      return { it, score };
    });

    scored.sort((a, b) => b.score - a.score || (b.it.date || "").localeCompare(a.it.date || ""));
    return scored.slice(0, 40).map((x) => x.it);
  }

  function renderQaMarkdown(rawText) {
    const safe = escapeMarketHtml(rawText || "");
    const lines = safe.split(/\r?\n/);
    const out = [];
    let inList = false;
    const inlineFmt = (s) =>
      s
        .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
        .replace(/`([^`]+)`/g, "<code>$1</code>");
    lines.forEach((line) => {
      const t = line.trim();
      if (!t) {
        if (inList) {
          out.push("</ul>");
          inList = false;
        }
        return;
      }
      if (/^#{2,4}\s+/.test(t)) {
        if (inList) {
          out.push("</ul>");
          inList = false;
        }
        const h = t.replace(/^#{2,4}\s+/, "");
        out.push(`<h4>${inlineFmt(h)}</h4>`);
      } else if (/^[-*•]\s+/.test(t)) {
        if (!inList) {
          out.push("<ul>");
          inList = true;
        }
        out.push(`<li>${inlineFmt(t.replace(/^[-*•]\s+/, ""))}</li>`);
      } else {
        if (inList) {
          out.push("</ul>");
          inList = false;
        }
        out.push(`<p>${inlineFmt(t)}</p>`);
      }
    });
    if (inList) out.push("</ul>");
    return out.join("");
  }

  async function initQaDeskView() {
    updateQaKeyBanner();
    if (!state.qaBridgeReady && IS_BRIDGE_HOST) {
      await checkBbBridgeHealth();
    }
    const isOwner = state.isOwnerLocal !== false;
    if ($("qaMemorySection")) $("qaMemorySection").classList.toggle("hidden", !isOwner);
    if ($("qaAutoLearnWrap")) $("qaAutoLearnWrap").classList.toggle("hidden", !isOwner);
    if ($("qaDistillBtn")) $("qaDistillBtn").classList.toggle("hidden", !isOwner);
    if (state.qaBridgeReady) {
      await loadQaThreads();
      if (isOwner) await loadQaMemories();
    }
  }

  async function loadQaThreads(selectThreadId = null) {
    if (!state.qaBridgeReady) return;
    try {
      const res = await fetch(`${BB_BRIDGE}/qa/threads`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      state.qaThreads = data.threads || [];
      const qb = data.qa_brain || {};
      if ($("qaBrainStats")) {
        $("qaBrainStats").textContent =
          state.isOwnerLocal !== false
            ? `대화 ${state.qaThreads.length}건 · 전략기억 ${qb.memories_count || 0}건`
            : `팀 공유 대화 ${state.qaThreads.length}건`;
      }
      renderQaThreadList();
      if (selectThreadId) {
        await openQaThread(selectThreadId);
      } else if (!state.qaActiveThread && state.qaThreads.length) {
        await openQaThread(state.qaThreads[0].id);
      }
    } catch {
      // ignore
    }
  }

  function renderQaThreadList() {
    const el = $("qaThreadList");
    if (!el) return;
    if (!state.qaThreads.length) {
      el.innerHTML = `<div class="signal-sub" style="padding:12px;">아직 저장된 전략 대화가 없습니다.<br/>오른쪽에서 첫 가설을 입력해 보세요.</div>`;
      return;
    }
    const activeId = state.qaActiveThread?.id || "";
    const isOwner = state.isOwnerLocal !== false;
    el.innerHTML = state.qaThreads
      .map(
        (t) => `
      <div class="qa-thread-item ${t.id === activeId ? "active" : ""}" data-qa-tid="${escapeHtml(t.id)}">
        <div class="qa-thread-row">
          <span class="qa-thread-title" title="${escapeMarketHtml(t.title)}">${escapeMarketHtml(t.title)}</span>
          ${
            isOwner
              ? `<button type="button" class="qa-thread-del" data-qa-del-tid="${escapeHtml(t.id)}" title="대화 삭제">✕</button>`
              : ""
          }
        </div>
        <div class="qa-thread-meta">
          <span>${escapeHtml((t.updated_at || "").slice(5, 16))}</span>
          <span>${t.turn_count || 0}턴${t.memory_count ? ` · 🧠${t.memory_count}` : ""}</span>
        </div>
      </div>`
      )
      .join("");
  }

  async function openQaThread(threadId) {
    if (!threadId || !state.qaBridgeReady) return;
    try {
      const res = await fetch(`${BB_BRIDGE}/qa/threads/${encodeURIComponent(threadId)}`, { cache: "no-store" });
      if (!res.ok) return;
      state.qaActiveThread = await res.json();
      renderQaThreadList();
      renderQaMessages();
    } catch {
      // ignore
    }
  }

  function createNewQaThread() {
    state.qaActiveThread = null;
    if ($("qaActiveTitle")) $("qaActiveTitle").textContent = "💬 새 전략 빌드업 대화 (Gemini 4 Neon)";
    if ($("qaActiveHypothesis")) {
      $("qaActiveHypothesis").textContent =
        "시장 인사이트 · BB 심층 리서치 · 모닝 1P · FITD 퀀트 · 블룸버그 · 과거 전략 기억을 통합해 전략을 함께 빌드업합니다.";
    }
    renderQaThreadList();
    renderQaMessages();
    if ($("qaInput")) $("qaInput").focus();
  }

  async function deleteQaThread(threadId) {
    if (!threadId || !confirm("이 전략 대화를 삭제할까요? (이미 저장된 자가학습 전략 메모리는 유지됩니다)")) return;
    try {
      const res = await fetch(`${BB_BRIDGE}/qa/threads/${encodeURIComponent(threadId)}`, { method: "DELETE" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (state.qaActiveThread?.id === threadId) state.qaActiveThread = null;
      await loadQaThreads();
      renderQaMessages();
    } catch (err) {
      alert(`삭제 실패: ${err.message}`);
    }
  }

  async function loadQaMemories() {
    if (!state.qaBridgeReady || state.isOwnerLocal === false) return;
    try {
      const res = await fetch(`${BB_BRIDGE}/qa/memory`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      state.qaMemories = data.memories || [];
      state.qaPlaybook = data.playbook || null;
      if ($("qaMemoryCount")) $("qaMemoryCount").textContent = String(state.qaMemories.length);
      renderQaMemories();
    } catch {
      // ignore
    }
  }

  function renderQaMemories() {
    const box = $("qaMemoryList");
    if (!box) return;
    box.classList.toggle("hidden", !state.qaMemoryOpen);
    if (!state.qaMemoryOpen) return;
    if (!state.qaMemories.length) {
      box.innerHTML = `<div class="signal-sub" style="padding:6px;">아직 축적된 전략 메모리가 없습니다. 대화를 나눈 뒤 [🧠 결론 확정·학습]을 눌러보세요.</div>`;
      return;
    }
    const pbHtml = state.qaPlaybook?.active_convictions?.length
      ? `<div class="qa-memory-card" style="border-color:rgba(124,58,237,0.4);background:rgba(124,58,237,0.06);">
           <strong>📘 진화형 전략 플레이북 (v${escapeHtml(String(state.qaPlaybook.version || 1))})</strong>
           <ul style="margin:4px 0 0 16px;padding:0;">
             ${state.qaPlaybook.active_convictions
               .slice(0, 3)
               .map((c) => `<li>${escapeMarketHtml(c)}</li>`)
               .join("")}
           </ul>
         </div>`
      : "";
    box.innerHTML =
      pbHtml +
      state.qaMemories
        .slice(0, 15)
        .map(
          (m) => `
        <div class="qa-memory-card">
          <div style="display:flex;justify-content:space-between;gap:4px;align-items:center;">
            <strong>[${escapeHtml(m.stance || "-")}] ${escapeMarketHtml(m.topic || "")}</strong>
            <button type="button" class="qa-thread-del" data-qa-del-mid="${escapeHtml(m.id)}" title="메모리 삭제">✕</button>
          </div>
          <div style="margin-top:3px;">${escapeMarketHtml(m.conclusion || "")}</div>
          ${m.trade_expression ? `<div class="signal-sub" style="margin-top:2px;">🎯 ${escapeMarketHtml(m.trade_expression)}</div>` : ""}
          ${m.kill_switch ? `<div class="signal-sub" style="margin-top:2px;">🛑 Kill Switch: ${escapeMarketHtml(m.kill_switch)}</div>` : ""}
          <div class="signal-sub" style="margin-top:2px;">${escapeHtml((m.updated_at || "").slice(0, 10))}${m.auto_distilled ? " · 자동추출" : " · 확정학습"}</div>
        </div>`
        )
        .join("");
  }

  async function deleteQaMemory(memoryId) {
    if (!memoryId || !confirm("이 자가학습 전략 메모리를 삭제할까요?")) return;
    try {
      const res = await fetch(`${BB_BRIDGE}/qa/memory/${encodeURIComponent(memoryId)}`, { method: "DELETE" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await loadQaMemories();
      await loadQaThreads(state.qaActiveThread?.id || null);
    } catch (err) {
      alert(`메모리 삭제 실패: ${err.message}`);
    }
  }

  function renderQaMessages() {
    const container = $("qaMessages");
    if (!container) return;
    const th = state.qaActiveThread;
    const msgs = th?.messages || [];

    if ($("qaActiveTitle")) {
      $("qaActiveTitle").textContent = th ? `🧭 ${maskMarket(th.title || "전략 빌드업 대화")}` : "💬 Gemini 4 Neon 전략 빌드업 Q&A";
    }
    if ($("qaActiveHypothesis")) {
      const attNames = (th?.attached_docs || []).map((d) => d.name).filter(Boolean);
      const attSuffix = attNames.length ? ` · 📎 기억된 첨부 ${attNames.length}건(${attNames.slice(-3).join(", ")})` : "";
      $("qaActiveHypothesis").textContent = th?.active_hypothesis
        ? `현재 핵심 가설: ${maskMarket(th.active_hypothesis)}${attSuffix}`
        : `시장 인사이트 · BB 심층 리서치 · 모닝 1P · FITD 퀀트 · 블룸버그 · 과거 전략 기억을 통합해 전략을 함께 빌드업합니다.${attSuffix}`;
    }

    if (!msgs.length) {
      const isOwner = state.isOwnerLocal !== false;
      container.innerHTML = `
        <div id="qaEmptyIntro" class="qa-empty-intro">
          <p style="font-size:13.5px;font-weight:600;margin-bottom:6px;">
            💡 단순 검색이 아니라, 가설 제기 → 데이터 교차 검증 → 반론 테스트 → 포지션 구체화까지 이어서 대화하세요.
          </p>
          <p class="signal-sub" style="margin-bottom:10px;">
            이전 턴의 논리와 과거 저장된 전략 결론을 계속 기억하며, 축적된 전략 메모리는 다음 BB 심층 리서치의 하나의 축으로 자동 연동됩니다.
          </p>
          <div class="qa-chips">
            <button class="qa-chip" data-qa="현재 대시보드(BB 리서치·모닝1P·FITD 퀀트·시장 뷰)를 종합해서 지금 가장 손익비가 좋은 채권 커브와 FX 전략 가설 2가지를 제시하고, 각각의 반론과 무효화 조건까지 같이 설계해줘">🎯 현재 최고 손익비 채권·FX 전략 빌드업</button>
            <button class="qa-chip" data-qa="최근 Tier 0.5~1 하우스들의 UST 10Y·KTB 금리 뷰 차이와 FITD 모멘텀 시그널이 충돌하는 지점을 짚고, 단기(1~2주) vs 분기 전략을 구분해 제안해줘">🏦 UST·KTB 하우스 뷰 vs 퀀트 충돌 해부</button>
            <button class="qa-chip" data-qa="이번 주 USD/KRW와 USD/JPY 핵심 논점·수급·개입 리스크를 종합해 진입 타이밍과 헤지 전략을 빌드업해줘">💱 USD/KRW · 엔화 전략 빌드업</button>
            ${
              isOwner
                ? `<button class="qa-chip" data-qa="이번 주차 HS 방 핵심 논점과 HS Macro Playbook 관점에서 지금 시장이 놓치고 있는 역발상 리스크 3가지를 정리해줘">📌 HS 관점 역발상 리스크 3가지</button>`
                : ""
            }
          </div>
        </div>`;
      container.querySelectorAll(".qa-chip").forEach((btn) => {
        btn.addEventListener("click", () => runResearchQa(btn.dataset.qa));
      });
      return;
    }

    container.innerHTML = msgs
      .map((m) => {
        if (m.role === "user") {
          const attHtml = (m.attached_refs || []).length
            ? `<div class="qa-pillars" style="margin-top:6px;">${m.attached_refs
                .map((n) => `<span class="qa-pillar-badge">📎 ${escapeHtml(n)}</span>`)
                .join("")}</div>`
            : "";
          return `
            <div class="qa-msg qa-msg-user">
              <div class="qa-msg-meta"><strong>👤 나</strong><span>${escapeHtml((m.ts || "").slice(5, 16))}</span></div>
              <div style="white-space:pre-wrap;">${escapeMarketHtml(m.content || "")}</div>
              ${attHtml}
            </div>`;
        }
        const pillars = (m.pillars_used || [])
          .map((p) => `<span class="qa-pillar-badge">${escapeMarketHtml(p)}</span>`)
          .join("");
        const memBadge = m.memory_id
          ? `<span class="qa-pillar-badge" style="background:rgba(16,185,129,0.14);color:#059669;border-color:rgba(16,185,129,0.35);">🧠 전략 메모리 자동 적재됨</span>`
          : "";
        return `
          <div class="qa-msg qa-msg-assistant">
            <div class="qa-msg-meta">
              <strong>🤖 ${escapeHtml(m.model || "Gemini 4 Neon")} · Strategy Co-Pilot</strong>
              <span>${escapeHtml((m.ts || "").slice(5, 16))}</span>
            </div>
            <div class="qa-md-body">${renderQaMarkdown(m.content || "")}</div>
            ${pillars || memBadge ? `<div class="qa-pillars">${pillars}${memBadge}</div>` : ""}
          </div>`;
      })
      .join("");
    container.scrollTop = container.scrollHeight;
  }

  async function distillActiveQaThread() {
    if (!state.qaActiveThread?.id) {
      alert("먼저 전략 대화를 1턴 이상 진행해 주세요.");
      return;
    }
    const btn = $("qaDistillBtn");
    const note = prompt("이 전략 결론에 함께 기록할 본인 코멘트/메모가 있다면 입력해 주세요 (비워두면 대화 내용만으로 자동 증류):", "");
    if (note === null) return;
    const origTxt = btn ? btn.textContent : "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "⏳ 전략 증류 중...";
    }
    try {
      const model = $("qaModelSelect")?.value || "gemini-4-neon-high";
      const res = await fetch(`${BB_BRIDGE}/qa/threads/${encodeURIComponent(state.qaActiveThread.id)}/distill`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_note: note, model }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      state.qaMemoryOpen = true;
      if ($("qaToggleMemoryBtn")) $("qaToggleMemoryBtn").textContent = "접기";
      await loadQaMemories();
      await loadQaThreads(state.qaActiveThread.id);
      alert(`🧠 자가학습 전략 메모리에 확정 저장되었습니다!\n\n주제: ${data.memory?.topic || ""}\n결론: ${data.memory?.conclusion || ""}\n\n앞으로 Q&A와 BB 심층 리서치의 핵심 축으로 자동 반영됩니다.`);
    } catch (err) {
      alert(`전략 결론 저장 실패: ${err.message}`);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origTxt;
      }
    }
  }

  async function promoteQaThreadToBb() {
    if (!state.qaActiveThread?.id) {
      alert("BB 심층 리서치로 승격할 전략 대화를 먼저 선택하거나 시작해 주세요.");
      return;
    }
    try {
      const res = await fetch(`${BB_BRIDGE}/qa/threads/${encodeURIComponent(state.qaActiveThread.id)}/promote-bb`, {
        cache: "no-store",
      });
      const brief = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(brief.error || `HTTP ${res.status}`);
      await openBbModal();
      if ($("bbCustomTopic")) $("bbCustomTopic").value = brief.topic || "";
      if ($("bbRefText")) $("bbRefText").value = brief.ref_text || "";
    } catch (err) {
      alert(`BB 리서치 승격 실패: ${err.message}`);
    }
  }

  function renderQaRefChips() {
    const listEl = $("qaRefFilesList");
    if (!listEl) return;
    if (!state.qaRefFiles.length) {
      listEl.innerHTML = "";
      return;
    }
    listEl.innerHTML = state.qaRefFiles
      .map((f, idx) => {
        const kb = f.size >= 1024 * 1024 ? `${(f.size / (1024 * 1024)).toFixed(1)}MB` : `${Math.max(1, Math.round(f.size / 1024))}KB`;
        return `<span class="bb-ref-chip">📎 ${escapeHtml(f.name)} <small>(${kb})</small> <button type="button" data-remove-qa-ref="${idx}" aria-label="제거">✕</button></span>`;
      })
      .join("");
  }

  function addQaRefFiles(fileList) {
    Array.from(fileList || []).forEach((f) => {
      if (state.qaRefFiles.length >= 5) return;
      if (f.size > 16 * 1024 * 1024) {
        alert(`파일 크기가 16MB를 초과하여 제외됩니다: ${f.name}`);
        return;
      }
      if (!state.qaRefFiles.some((x) => x.name === f.name && x.size === f.size)) {
        state.qaRefFiles.push(f);
      }
    });
    renderQaRefChips();
  }

  async function runResearchQa(questionText) {
    const rawInput = (questionText || $("qaInput").value || "").trim();
    const pendingFiles = state.qaRefFiles.slice(0, 5);
    if (!rawInput && !pendingFiles.length) return;
    const q =
      rawInput ||
      "첨부한 자료의 핵심 논거·수치를 대시보드 데이터(블룸버그·FITD 퀀트·시장 뷰)와 교차 검증해 전략적 시사점을 분석해줘.";
    $("qaInput").value = "";

    const cfg = getGitHubConfig();
    if (!state.qaBridgeReady && IS_BRIDGE_HOST) {
      await checkBbBridgeHealth();
    }
    const useBridgeQa = Boolean(state.qaBridgeReady);
    if (!useBridgeQa && !cfg.geminiKey) {
      updateQaKeyBanner();
      openModal("settingsModal");
      return;
    }

    const contextItems = rankItemsForQuestion(q).map((it) => ({
      date: it.date,
      tier: it.tier || "tier3",
      category: `${it._l1Label} > ${it._l2Label}`,
      stance: it.stance || "neutral",
      is_delta: Boolean(it.is_delta),
      title: it.title,
      summary: it.summary,
      bullets: (it.bullets || []).slice(0, 4),
      rooms: (it.sources || []).map((s) => s.room_name),
    }));

    if (useBridgeQa) {
      const model = $("qaModelSelect")?.value || "gemini-4-neon-high";
      const useWeb = Boolean($("qaUseWeb") ? $("qaUseWeb").checked : true);
      const autoLearn = Boolean($("qaAutoLearn") ? $("qaAutoLearn").checked : true);
      const submitBtn = $("qaSubmitBtn");
      const progBar = $("qaProgressBar");
      const progStep = $("qaProgressStep");
      const progLogs = $("qaProgressLogs");

      let encodedFiles = [];
      const attachedNames = [];
      try {
        for (const f of pendingFiles) {
          const b64 = await readFileAsBase64(f);
          encodedFiles.push({ name: f.name, content_b64: b64 });
          attachedNames.push(f.name);
        }
      } catch (fErr) {
        alert(fErr.message);
        return;
      }

      state.qaRefFiles = [];
      renderQaRefChips();
      if ($("qaRefFiles")) $("qaRefFiles").value = "";

      // 낙관적 사용자 메시지 표시
      if (!state.qaActiveThread) {
        state.qaActiveThread = { id: "", title: q.slice(0, 28), messages: [] };
      }
      state.qaActiveThread.messages.push({
        role: "user",
        content: q,
        ts: new Date().toISOString().slice(0, 16).replace("T", " "),
        attached_refs: attachedNames,
      });
      renderQaMessages();

      if (submitBtn) submitBtn.disabled = true;
      if (progBar) progBar.classList.remove("hidden");
      if (progStep) {
        progStep.textContent = attachedNames.length
          ? `📎 첨부 자료 ${attachedNames.length}건 분석 및 ${model} 컨텍스트 로딩 중...`
          : `1/3 ${model} 전략 빌드업 컨텍스트 로딩 중...`;
      }
      if (progLogs) progLogs.textContent = "";

      try {
        const resp = await fetch(`${BB_BRIDGE}/qa/ask`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            thread_id: state.qaActiveThread.id || "",
            question: q,
            context_items: contextItems,
            ref_files: encodedFiles,
            model,
            use_web: useWeb,
            auto_learn: autoLearn,
            async: true,
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);

        // 비동기 폴링 (404 안전 종료 포함)
        if (data.job_id) {
          if (state.qaPollTimer) clearInterval(state.qaPollTimer);
          state.qaPollTimer = setInterval(async () => {
            try {
              const stRes = await fetch(`${BB_BRIDGE}/qa/status/${encodeURIComponent(data.job_id)}`, { cache: "no-store" });
              if (stRes.status === 404) {
                clearInterval(state.qaPollTimer);
                state.qaPollTimer = null;
                if (submitBtn) submitBtn.disabled = false;
                if (progStep) progStep.textContent = "⚠️ 브리지 서버가 재시작되어 이전 작업이 중단되었습니다. 다시 전송해 주세요.";
                return;
              }
              if (!stRes.ok) return;
              const job = await stRes.json();
              if (progStep) progStep.textContent = job.step || "추론 중...";
              if (progLogs) progLogs.textContent = (job.logs || []).join("\n");
              if (job.status === "done") {
                clearInterval(state.qaPollTimer);
                state.qaPollTimer = null;
                if (submitBtn) submitBtn.disabled = false;
                if (progBar) progBar.classList.add("hidden");
                if (job.result?.thread) {
                  state.qaActiveThread = job.result.thread;
                  renderQaMessages();
                }
                await loadQaThreads(job.result?.thread_id || data.thread_id);
                if (state.isOwnerLocal !== false) await loadQaMemories();
              } else if (job.status === "error") {
                clearInterval(state.qaPollTimer);
                state.qaPollTimer = null;
                if (submitBtn) submitBtn.disabled = false;
                if (progStep) progStep.textContent = `❌ 오류: ${job.error || "응답 생성 실패"}`;
              }
            } catch {
              // retry next tick
            }
          }, 1800);
        } else if (data.answer) {
          if (submitBtn) submitBtn.disabled = false;
          if (progBar) progBar.classList.add("hidden");
          state.qaActiveThread.messages.push({ role: "assistant", content: data.answer, ts: "", model });
          renderQaMessages();
        }
      } catch (err) {
        if (submitBtn) submitBtn.disabled = false;
        if (progStep) progStep.textContent = `❌ 질의 실패: ${err.message}`;
      }
      return;
    }

    // Fallback: GitHub Pages 직접 접속 시 (로컬 브리지 없음)
    if (!state.qaActiveThread) state.qaActiveThread = { id: "", title: q.slice(0, 28), messages: [] };
    state.qaActiveThread.messages.push({ role: "user", content: q, ts: "" });
    renderQaMessages();

    const prompt = `당신은 매크로·금리·FX 수석 전략 애널리스트입니다.
반드시 아래 [수집된 리서치 자료]에 근거해서 사용자 질문에 구조화하여 한국어로 답변하세요.
- Tier 0(HS), Tier 0.5(핵심 오피니언), Tier 1 채권·FX·매크로 하우스 의견을 최우선으로 인용하고, 출처 채널명과 날짜를 괄호로 밝혀주세요.
- 본문에서 '리앤리'나 'Risk & Return' 대신 항상 'HS'로, '텔레그램' 대신 '시장'으로 표기하세요.

[사용자 질문]
${q}

[수집된 리서치 자료 (${contextItems.length}건)]
${JSON.stringify(contextItems)}`;

    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(cfg.geminiKey)}`;
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.25 } }),
      });
      if (!resp.ok) {
        const err = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${err.slice(0, 200)}`);
      }
      const data = await resp.json();
      const answer = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("\n").trim() || "응답을 생성하지 못했습니다.";
      state.qaActiveThread.messages.push({ role: "assistant", content: maskMarket(answer), ts: "", model: "gemini-api" });
      renderQaMessages();
    } catch (err) {
      state.qaActiveThread.messages.push({ role: "assistant", content: `질의 실패: ${err.message}`, ts: "", model: "error" });
      renderQaMessages();
    }
  }

  // ===== BB Deep Research (Local Bridge: Bloomberg + Gemini 4 Neon + Web) =====
  async function checkBbBridgeHealth() {
    const badge = $("bbBridgeBadge");
    const modalText = $("bbModalHealthText");
    const offlineBox = $("bbOfflineWarning");
    const startBtn = $("bbStartBtn");

    try {
      const res = await fetch(`${BB_BRIDGE}/health`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const h = await res.json();
      state.bbHealth = h;
      state.isOwnerLocal = h.is_owner !== false;
      state.qaBridgeReady = Boolean(h.qa_bridge_ready);
      state.localGhSyncReady = Boolean(h.gh_sync_ready);
      updateQaKeyBanner();

      // 팀원 사내망 접속 시 관리자 전용 버튼(설정·업데이트·FITD 자동게시) 및 HS(R&R) 채널 UI 완전 숨김
      if (!state.isOwnerLocal) {
        if ($("settingsBtn")) $("settingsBtn").classList.add("hidden");
        if ($("updateBtn")) $("updateBtn").classList.add("hidden");
        const autoPubWrap = $("bbAutoPublishFitd")?.closest(".settings-section");
        if (autoPubWrap) autoPubWrap.classList.add("hidden");
        const hsLensWrap = $("bbUseRnrLens")?.closest(".settings-section");
        if (hsLensWrap) hsLensWrap.classList.add("hidden");
        if ($("bbUseRnrLens")) $("bbUseRnrLens").checked = false;
        const t1Opt = document.querySelector("#tierFilter option[value='t1']");
        if (t1Opt) t1Opt.textContent = "⭐ T0.5 오피니언 + T1 핵심";
        const highStatLbl = $("statHighItems")?.previousElementSibling;
        if (highStatLbl) highStatLbl.textContent = "Tier 0.5/1 핵심";
        document.querySelectorAll(".qa-chip").forEach((chip) => {
          if (/HS|R&R|리앤리/i.test(chip.textContent || chip.dataset.qa || "")) {
            chip.classList.add("hidden");
          }
        });
      }

      const bbOk = Boolean(h.bb_connected);
      const agyOk = Boolean(h.agy_ready);

      if (!state.isOwnerLocal && agyOk) {
        badge.textContent = "🟢 팀 공유 모드 · Q&A & 심층 IC 리서치 활성 (텍스트 전용)";
        badge.className = "bb-status-pill ok";
        modalText.textContent = "🟢 팀 공유 안전 모드 (원시 시계열 제외 · 텍스트 IC 리서치)";
      } else if (bbOk && agyOk) {
        badge.textContent = "🟢 로컬 브리지 · Bloomberg · Gemini 4 Neon 연결됨";
        badge.className = "bb-status-pill ok";
        modalText.textContent = "🟢 Bloomberg(8194) & Antigravity CLI 준비 완료";
      } else if (agyOk) {
        badge.textContent = "🟡 브리지 연결됨 (Bloomberg 미감지)";
        badge.className = "bb-status-pill warn";
        modalText.textContent = "🟡 터미널 미실행 상태 (웹·텔레그램 중심으로 연구 가능)";
      } else {
        badge.textContent = "🟡 Antigravity CLI 확인 필요";
        badge.className = "bb-status-pill warn";
        modalText.textContent = "🟡 agy CLI가 감지되지 않았습니다.";
      }
      offlineBox.classList.add("hidden");
      startBtn.disabled = !agyOk;
      const rnrEl = $("bbRnrBrainStatus");
      const rnrChk = $("bbUseRnrLens");
      if (rnrEl && h.rnr_brain) {
        const rb = h.rnr_brain;
        if (rb.ready) {
          rnrEl.textContent = `🟢 학습 완료 (v${rb.playbook_version} · ${rb.weeks_covered}주 · ${rb.episodes_count}개 에피소드 · ${rb.date_span})`;
          if (rnrChk) rnrChk.disabled = false;
        } else {
          rnrEl.textContent = `⏳ 미학습 (블룸버그 5년 DB ${rb.bb_5y_ready ? "준비됨" : "대기"} · PC에서 run_rnr_brain_sync.bat 실행 시 자동 활성화)`;
          if (rnrChk) {
            rnrChk.checked = false;
            rnrChk.disabled = true;
          }
        }
      }
      const icEl = $("bbIcBrainStatus");
      const icChk = $("bbUseIcDebate");
      if (icEl && h.ic_brain) {
        const ib = h.ic_brain;
        if (ib.ready) {
          icEl.textContent = `🟢 4-Panel Brain 가동 (인물 DB ${ib.speakers_tracked || 0}명 · 수급 촉매 ${ib.flow_catalysts_tracked || 0}건 · 누적 IC ${ib.ledger_debates || 0}건)`;
          if (icChk) icChk.disabled = false;
        } else {
          icEl.textContent = "⏳ IC Brain 초기화 대기 중";
        }
      }
      return h;
    } catch {
      state.bbHealth = null;
      state.localGhSyncReady = false;
      badge.textContent = "🔴 로컬 BB 브리지 미실행";
      badge.className = "bb-status-pill offline";
      modalText.textContent = "🔴 로컬 브리지(127.0.0.1:8765) 연결 안 됨";
      offlineBox.classList.remove("hidden");
      startBtn.disabled = true;
      return null;
    }
  }

  async function loadBbTopics(force = false) {
    const listEl = $("bbTopicsList");
    listEl.innerHTML = `<div class="signal-sub" style="padding:10px;">텔레그램 최신 핵심 주제를 분석하는 중...</div>`;
    try {
      const url = force ? `${BB_BRIDGE}/topics?force=1` : `${BB_BRIDGE}/topics`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const topics = json.topics || [];
      if (!topics.length) {
        listEl.innerHTML = `<div class="signal-sub" style="padding:10px;">추천 주제가 없습니다. 아래에 직접 연구 주제를 입력해 주세요.</div>`;
        return;
      }
      listEl.innerHTML = topics
        .map(
          (t, i) => `
          <label class="bb-topic-item">
            <input type="checkbox" name="bbTopicChk" value="${escapeHtml(t.title)}" ${i < 2 ? "checked" : ""} />
            <div>
              <div style="font-size:13.2px;font-weight:600;">${escapeHtml(t.title)}</div>
              <div class="signal-sub">${escapeHtml(t.category || "FICC")} · ${escapeHtml(t.why_now || "")}</div>
            </div>
          </label>`
        )
        .join("");
    } catch {
      listEl.innerHTML = `<div class="signal-sub" style="padding:10px;">로컬 브리지 연결 후 주제가 표시됩니다.</div>`;
    }
  }

  async function openBbModal() {
    openModal("bbModal");
    const h = await checkBbBridgeHealth();
    if (h) loadBbTopics(false);
  }

  async function initBbDeskView() {
    const h = await checkBbBridgeHealth();
    if (!h) {
      $("bbReportSelect").classList.add("hidden");
      $("bbReportContainer").innerHTML = `
        <div class="empty-state">
          <p><strong>브라우저에서 로컬 BB 브리지(127.0.0.1:8765) 연결이 차단되었거나 미실행 상태입니다.</strong></p>
          <p style="margin-top:8px;font-size:13px;">
            Chrome의 HTTPS→로컬 보안 정책으로 막힌 경우, 아래 버튼으로 로컬 주소에서 열면 동일한 최신 대시보드 + 블룸버그 심층 리서치를 바로 쓰실 수 있습니다.
          </p>
          <p style="margin-top:12px;">
            <a href="http://127.0.0.1:8765/" target="_blank" rel="noopener" class="btn btn-bb" style="display:inline-flex;text-decoration:none;">🖥️ 로컬 BB 데스크 열기 (http://127.0.0.1:8765) ↗</a>
          </p>
        </div>`;
      return;
    }
    await loadBbReports();
  }

  async function loadBbReports(selectId = null) {
    try {
      const res = await fetch(`${BB_BRIDGE}/reports`, { cache: "no-store" });
      if (!res.ok) return;
      const json = await res.json();
      state.bbReports = json.reports || [];
      const sel = $("bbReportSelect");

      if (!state.bbReports.length) {
        state.bbActiveReport = null;
        sel.classList.add("hidden");
        if (!state.bbPollTimer) {
          $("bbReportContainer").innerHTML = `
            <div class="empty-state">
              <p><strong>아직 생성된 BB 심층 리서치 보고서가 없습니다.</strong></p>
              <p style="margin-top:6px;font-size:13px;">우측 상단 <strong>[🔬 새 심층 연구]</strong>를 눌러 텔레그램 핵심 주제 + 웹 문헌 + 블룸버그 실데이터 분석을 시작해 보세요.</p>
            </div>`;
        }
        return;
      }

      sel.classList.remove("hidden");
      const validPrev = state.bbReports.some((r) => r.id === state.bbActiveReport?.id) ? state.bbActiveReport.id : null;
      const targetId = selectId || validPrev || state.bbReports[0].id;
      sel.innerHTML = state.bbReports
        .map(
          (r) =>
            `<option value="${escapeHtml(r.id)}" ${r.id === targetId ? "selected" : ""}>[${escapeHtml(
              r.created_at.slice(5, 16)
            )}${r.revision > 1 ? ` · v${r.revision}` : ""}] ${escapeMarketHtml(r.report_title)}</option>`
        )
        .join("");

      await loadBbReportDetail(targetId);
    } catch {
      // ignore
    }
  }

  async function loadBbReportDetail(reportId) {
    try {
      const res = await fetch(`${BB_BRIDGE}/reports/${encodeURIComponent(reportId)}`, { cache: "no-store" });
      if (!res.ok) return;
      const report = await res.json();
      state.bbActiveReport = report;
      renderBbReport(report);
    } catch {
      // ignore
    }
  }

  function renderSvgLineChart(ticker, dates, seriesObj) {
    if (!seriesObj || !Array.isArray(seriesObj.values)) return "";
    const pts = [];
    seriesObj.values.forEach((v, i) => {
      if (v !== null && v !== undefined && !Number.isNaN(Number(v))) {
        pts.push({ i, v: Number(v), d: dates[i] || "" });
      }
    });
    if (pts.length < 2) return "";

    const vals = pts.map((p) => p.v);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = maxV - minV || 1;
    const W = 280;
    const H = 84;
    const pad = 6;

    const poly = pts
      .map((p, idx) => {
        const x = pad + (idx / (pts.length - 1)) * (W - pad * 2);
        const y = H - pad - ((p.v - minV) / span) * (H - pad * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");

    const first = pts[0];
    const last = pts[pts.length - 1];
    const diff = last.v - first.v;
    const stroke = diff >= 0 ? "#38bdf8" : "#f43f5e";

    return `
      <div class="bb-chart-box">
        <div class="bb-chart-head">
          <strong>${escapeHtml(seriesObj.label || ticker)}</strong>
          <span><strong>${last.v}</strong> <small class="signal-sub">(${first.d.slice(5)}~${last.d.slice(5)})</small></span>
        </div>
        <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" style="display:block;">
          <polyline fill="none" stroke="${stroke}" stroke-width="2" points="${poly}" />
        </svg>
        <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-dim);margin-top:3px;">
          <span>Min ${minV.toFixed(2)}</span>
          <span>${escapeHtml(ticker)}</span>
          <span>Max ${maxV.toFixed(2)}</span>
        </div>
      </div>`;
  }

  function buildBbReportMarkdown(report) {
    const lines = [];
    lines.push(`# ${report.report_title || "FICC 심층 리서치 보고서"}`);
    lines.push("");
    lines.push(`> - **생성일시:** ${report.created_at || "-"}`);
    lines.push(`> - **분석 모델:** ${report.model || "-"}`);
    lines.push(`> - **안내:** 본 문서는 블룸버그 원시 시계열(차트·스냅샷 테이블)을 제외한 텍스트 리서치 보고서입니다.`);
    lines.push("");

    const exec = report.executive_summary || [];
    if (exec.length) {
      lines.push("## Executive Summary");
      lines.push("");
      exec.forEach((x) => lines.push(`- ${x}`));
      lines.push("");
    }

    (report.sections || []).forEach((sec, idx) => {
      lines.push("---");
      lines.push("");
      lines.push(`## ${idx + 1}. ${sec.topic || "연구 주제"}`);
      if (sec.research_type) {
        lines.push(`*유형: ${sec.research_type}*`);
      }
      lines.push("");
      if (sec.core_thesis) {
        lines.push(`> **핵심 결론:** ${sec.core_thesis}`);
        lines.push("");
      }
      if (sec.telegram_consensus) {
        lines.push("### 시장 논의 & 주요 하우스 시각");
        lines.push("");
        lines.push(sec.telegram_consensus);
        lines.push("");
      }
      if (sec.ic_verdict && sec.ic_verdict.alignment_status) {
        const icv = sec.ic_verdict;
        lines.push(`### ⚔️ Quantamental 4-Panel IC 판정 (${icv.alignment_status})`);
        lines.push("");
        if (icv.alignment_headline) {
          lines.push(`> ${icv.alignment_headline}`);
          lines.push("");
        }
        if ((icv.panel_scorecard || []).length) {
          lines.push("| 전문 패널 | 방향성 | 확신도 | 레짐 가중치 | 핵심 논거 |");
          lines.push("|---|---|---|---|---|");
          icv.panel_scorecard.forEach((ps) => {
            const esc = (v) => String(v || "").replace(/\|/g, "\\|").replace(/\n/g, " ");
            lines.push(`| ${esc(ps.panel)} | ${esc(ps.direction)} | ${esc(ps.conviction)} | ${esc(ps.weight_pct)} | ${esc(ps.key_point)} |`);
          });
          lines.push("");
        }
        if ((icv.debate_verdicts || []).length) {
          lines.push("#### 🥊 2라운드 교차 반박 & CIO 쟁점 판정");
          lines.push("");
          icv.debate_verdicts.forEach((dv) => {
            lines.push(`- **쟁점: ${dv.issue || ""}**`);
            if (dv.side_a) lines.push(`  - 발제 논거: ${dv.side_a}`);
            if (dv.rebuttal) lines.push(`  - 교차 반박: ${dv.rebuttal}`);
            if (dv.cio_ruling) lines.push(`  - **CIO 판정:** ${dv.cio_ruling}`);
          });
          lines.push("");
        }
        const tvs = icv.tactical_vs_structural || {};
        if (tvs.short_term_1_2w || tvs.medium_term_1q || tvs.kill_switch) {
          lines.push("#### 🎯 시계별 전략 & 정량 Kill Switch");
          lines.push("");
          if (tvs.short_term_1_2w) lines.push(`- **단기 전술 (1~2주):** ${tvs.short_term_1_2w}`);
          if (tvs.medium_term_1q) lines.push(`- **중기 구조 (1분기):** ${tvs.medium_term_1q}`);
          if (tvs.kill_switch) lines.push(`- **무효화 조건 (Kill Switch):** ${tvs.kill_switch}`);
          lines.push("");
        }
      }
      if (sec.rnr_lens_analysis) {
        lines.push("### 🧠 HS 매크로 관점 렌즈 분석");
        lines.push("");
        lines.push(sec.rnr_lens_analysis);
        lines.push("");
      }
      if ((sec.historical_rnr_parallels || []).length) {
        lines.push("### 🕰️ 과거 HS 유사 국면 & 블룸버그 사후 복기 대조");
        lines.push("");
        sec.historical_rnr_parallels.forEach((p) => {
          lines.push(`- **[${p.week_date || "-"}] ${p.past_topic || ""}**`);
          if (p.past_rnr_logic) lines.push(`  - **당시 HS 논리:** ${p.past_rnr_logic}`);
          if (p.actual_bb_outcome) lines.push(`  - **사후 실제 결과:** ${p.actual_bb_outcome}`);
          if (p.lesson_for_now) lines.push(`  - **현재 적용 시사점:** ${p.lesson_for_now}`);
        });
        lines.push("");
      }
      (sec.deep_analysis || []).forEach((d) => {
        lines.push(`### ${d.heading || "심층 분석"}`);
        lines.push("");
        if (d.body) {
          lines.push(d.body);
          lines.push("");
        }
        (d.key_points || []).forEach((p) => lines.push(`- ${p}`));
        if ((d.key_points || []).length) lines.push("");
      });

      if ((sec.speaker_timeline || []).length) {
        lines.push("### 인물 성향 & 발언 스탠스 타임라인");
        lines.push("");
        lines.push("| 시점 | 인물 | 스탠스 | 발언 요지 및 변화 의미 |");
        lines.push("|---|---|---|---|");
        sec.speaker_timeline.forEach((tl) => {
          const esc = (v) => String(v || "").replace(/\|/g, "\\|").replace(/\n/g, " ");
          lines.push(`| ${esc(tl.date)} | ${esc(tl.speaker)} | ${esc(tl.stance)} | ${esc(tl.quote_or_summary)} |`);
        });
        lines.push("");
      }

      if ((sec.scenarios || []).length) {
        lines.push("### 향후 시나리오 & 관찰 변수");
        lines.push("");
        sec.scenarios.forEach((sc) => {
          const prob = sc.probability ? ` (${sc.probability})` : "";
          lines.push(`- **${sc.name || "Scenario"}${prob}**`);
          if (sc.trigger) lines.push(`  - **관찰 변수:** ${sc.trigger}`);
          if (sc.market_implication) lines.push(`  - **시장 함의:** ${sc.market_implication}`);
        });
        lines.push("");
      }

      if ((sec.web_references || []).length) {
        lines.push("### 외부 참고 문헌 · 공식 발언 · 보도");
        lines.push("");
        sec.web_references.forEach((rf) => {
          const src = rf.source ? `[${rf.source}] ` : "";
          if (rf.url) {
            lines.push(`- ${src}[${rf.title || rf.url}](${rf.url})`);
          } else {
            lines.push(`- ${src}${rf.title || ""}`);
          }
        });
        lines.push("");
      }
    });

    return lines.map((ln) => maskMarket(ln)).join("\n");
  }

  function downloadBbReportMarkdown(report) {
    const md = buildBbReportMarkdown(report);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeId = String(report.id || "ficc-research").replace(/[^a-zA-Z0-9_\-]/g, "");
    a.href = url;
    a.download = `${safeId}_text_report.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function exportBbReportPdf(report) {
    const win = window.open("", "_blank");
    if (!win) {
      alert("브라우저 팝업이 차단되었습니다. 이 사이트의 팝업을 허용한 뒤 다시 시도해 주세요.");
      return;
    }

    const execItems = (report.executive_summary || []).map((x) => `<li>${escapeMarketHtml(x)}</li>`).join("");
    const secHtml = (report.sections || [])
      .map((sec, idx) => {
        const deep = (sec.deep_analysis || [])
          .map(
            (d) => `
            <div class="block">
              <h3>${escapeMarketHtml(d.heading || "")}</h3>
              <p>${escapeMarketHtml(d.body || "")}</p>
              ${(d.key_points || []).length ? `<ul>${d.key_points.map((p) => `<li>${escapeMarketHtml(p)}</li>`).join("")}</ul>` : ""}
            </div>`
          )
          .join("");

        const tl = (sec.speaker_timeline || []).length
          ? `<div class="block">
              <h3>인물 성향 &amp; 발언 스탠스 타임라인</h3>
              <table>
                <thead><tr><th style="width:14%">시점</th><th style="width:18%">인물</th><th style="width:12%">스탠스</th><th>발언 요지 및 변화 의미</th></tr></thead>
                <tbody>
                  ${sec.speaker_timeline
                    .map(
                      (t) => `<tr><td>${escapeHtml(t.date)}</td><td><strong>${escapeHtml(t.speaker)}</strong></td><td>${escapeHtml(t.stance)}</td><td>${escapeHtml(t.quote_or_summary)}</td></tr>`
                    )
                    .join("")}
                </tbody>
              </table>
            </div>`
          : "";

        const scen = (sec.scenarios || []).length
          ? `<div class="block">
              <h3>향후 시나리오 &amp; 관찰 변수</h3>
              <div class="scen-grid">
                ${sec.scenarios
                  .map(
                    (sc) => `
                    <div class="scen-card">
                      <div class="scen-head"><strong>${escapeHtml(sc.name)}</strong><span>${escapeHtml(sc.probability || "")}</span></div>
                      <div class="muted"><strong>관찰 변수:</strong> ${escapeHtml(sc.trigger || "")}</div>
                      <div><strong>시장 함의:</strong> ${escapeHtml(sc.market_implication || "")}</div>
                    </div>`
                  )
                  .join("")}
              </div>
            </div>`
          : "";

        const refs = (sec.web_references || []).length
          ? `<div class="block">
              <h3>외부 참고 문헌 · 공식 발언 · 보도</h3>
              <ul class="refs">
                ${sec.web_references
                  .map((rf) =>
                    rf.url
                      ? `<li>[${escapeHtml(rf.source || "Web")}] <a href="${escapeHtml(rf.url)}">${escapeHtml(rf.title || rf.url)}</a> <span class="url">(${escapeHtml(rf.url)})</span></li>`
                      : `<li>[${escapeHtml(rf.source || "Ref")}] ${escapeHtml(rf.title || "")}</li>`
                  )
                  .join("")}
              </ul>
            </div>`
          : "";

        return `
          <section class="section">
            <div class="sec-head">
              <h2>${idx + 1}. ${escapeHtml(sec.topic || "")}</h2>
              ${sec.research_type ? `<span class="tag">${escapeHtml(sec.research_type)}</span>` : ""}
            </div>
            ${sec.core_thesis ? `<div class="thesis"><strong>핵심 결론:</strong> ${escapeHtml(sec.core_thesis)}</div>` : ""}
            ${sec.telegram_consensus ? `<div class="block"><h3>시장 논의 &amp; 주요 하우스 시각</h3><p>${escapeMarketHtml(sec.telegram_consensus)}</p></div>` : ""}
            ${
              sec.ic_verdict && sec.ic_verdict.alignment_status
                ? `<div class="block">
                    <h3>Quantamental 4-Panel IC 판정 (${escapeHtml(sec.ic_verdict.alignment_status)})</h3>
                    ${sec.ic_verdict.alignment_headline ? `<p><strong>${escapeHtml(sec.ic_verdict.alignment_headline)}</strong></p>` : ""}
                    ${
                      (sec.ic_verdict.panel_scorecard || []).length
                        ? `<table><thead><tr><th>패널</th><th>방향</th><th>확신도</th><th>가중치</th><th>핵심 논거</th></tr></thead><tbody>${sec.ic_verdict.panel_scorecard
                            .map((ps) => `<tr><td><strong>${escapeHtml(ps.panel)}</strong></td><td>${escapeHtml(ps.direction)}</td><td>${escapeHtml(ps.conviction)}</td><td>${escapeHtml(ps.weight_pct)}</td><td>${escapeHtml(ps.key_point)}</td></tr>`)
                            .join("")}</tbody></table>`
                        : ""
                    }
                    ${
                      (sec.ic_verdict.debate_verdicts || []).length
                        ? `<ul>${sec.ic_verdict.debate_verdicts
                            .map((dv) => `<li><strong>${escapeHtml(dv.issue)}</strong> — 발제: ${escapeHtml(dv.side_a)} / 반박: ${escapeHtml(dv.rebuttal)} / <strong>CIO 판정:</strong> ${escapeHtml(dv.cio_ruling)}</li>`)
                            .join("")}</ul>`
                        : ""
                    }
                    ${
                      sec.ic_verdict.tactical_vs_structural
                        ? `<p><strong>단기(1~2주):</strong> ${escapeHtml(sec.ic_verdict.tactical_vs_structural.short_term_1_2w || "-")} | <strong>중기(1분기):</strong> ${escapeHtml(sec.ic_verdict.tactical_vs_structural.medium_term_1q || "-")} | <strong>Kill Switch:</strong> ${escapeHtml(sec.ic_verdict.tactical_vs_structural.kill_switch || "-")}</p>`
                        : ""
                    }
                  </div>`
                : ""
            }
            ${sec.rnr_lens_analysis ? `<div class="block"><h3>HS 매크로 관점 렌즈 분석</h3><p>${escapeHtml(sec.rnr_lens_analysis)}</p></div>` : ""}
            ${
              (sec.historical_rnr_parallels || []).length
                ? `<div class="block"><h3>과거 HS 유사 국면 &amp; 사후 복기 대조</h3><ul>${sec.historical_rnr_parallels
                    .map(
                      (p) =>
                        `<li><strong>[${escapeHtml(p.week_date || "-")}] ${escapeHtml(p.past_topic || "")}</strong> — 논리: ${escapeHtml(p.past_rnr_logic || "")} / 사후 결과: ${escapeHtml(p.actual_bb_outcome || "")} / 시사점: ${escapeHtml(p.lesson_for_now || "")}</li>`
                    )
                    .join("")}</ul></div>`
                : ""
            }
            ${deep}
            ${tl}
            ${scen}
            ${refs}
          </section>`;
      })
      .join("");

    const docHtml = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(report.report_title || "FICC 심층 리서치 보고서")}</title>
<style>
  @page { size: A4; margin: 16mm 14mm; }
  body { font-family: "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif; color: #111827; line-height: 1.62; font-size: 10.5pt; max-width: 820px; margin: 0 auto; padding: 18px; }
  h1 { font-size: 17pt; line-height: 1.3; margin: 0 0 8px; color: #0f172a; }
  h2 { font-size: 13pt; margin: 0; color: #0f172a; }
  h3 { font-size: 10.8pt; margin: 0 0 6px; color: #1e3a8a; }
  p { margin: 0 0 8px; text-align: justify; }
  ul { margin: 4px 0 8px 18px; padding: 0; }
  li { margin-bottom: 4px; }
  .meta { font-size: 9pt; color: #475569; border-bottom: 2px solid #0f172a; padding-bottom: 10px; margin-bottom: 14px; }
  .notice { font-size: 8.5pt; color: #64748b; margin-top: 4px; }
  .exec { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; padding: 12px 14px; margin-bottom: 16px; }
  .section { margin-top: 18px; padding-top: 12px; border-top: 1px solid #cbd5e1; }
  .sec-head { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; margin-bottom: 10px; }
  .tag { font-size: 8.5pt; padding: 2px 8px; border-radius: 999px; background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; white-space: nowrap; }
  .thesis { background: #eff6ff; border-left: 3.5px solid #2563eb; padding: 10px 12px; border-radius: 4px; margin-bottom: 12px; font-size: 10.2pt; }
  .block { margin-bottom: 12px; break-inside: avoid; }
  table { width: 100%; border-collapse: collapse; font-size: 9.2pt; margin-top: 4px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f1f5f9; font-weight: 700; }
  .scen-grid { display: grid; grid-template-columns: 1fr; gap: 8px; }
  .scen-card { border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 10px; background: #fcfcfd; font-size: 9.6pt; }
  .scen-head { display: flex; justify-content: space-between; margin-bottom: 4px; }
  .muted { color: #475569; margin-bottom: 3px; }
  .refs { font-size: 9pt; color: #334155; }
  .refs a { color: #1d4ed8; text-decoration: none; }
  .url { color: #64748b; word-break: break-all; font-size: 8.2pt; }
  @media print { body { padding: 0; } }
</style>
</head>
<body>
  <h1>${escapeHtml(report.report_title || "FICC 심층 리서치 보고서")}</h1>
  <div class="meta">
    생성일시: ${escapeHtml(report.created_at || "-")} · 분석 모델: <strong>${escapeHtml(report.model || "-")}</strong>
    <div class="notice">※ 본 PDF는 블룸버그 원시 시계열(차트·스냅샷 테이블)을 제외한 텍스트 리서치 요약본입니다.</div>
  </div>
  ${execItems ? `<div class="exec"><h3>Executive Summary</h3><ul>${execItems}</ul></div>` : ""}
  ${secHtml}
  <script>window.onload = function(){ setTimeout(function(){ window.print(); }, 250); };</script>
</body>
</html>`;

    win.document.open();
    win.document.write(docHtml);
    win.document.close();
  }

  async function publishBbReportToFitd(report, btnEl) {
    if (!report || !report.id) return;
    const origText = btnEl ? btnEl.textContent : "";
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = "⏳ 업로드 중...";
    }
    try {
      const res = await fetch(`${BB_BRIDGE}/reports/${encodeURIComponent(report.id)}/publish-fitd`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      report.fitd_note_published = data;
      if (btnEl) {
        btnEl.textContent = `✅ FITD Note #${data.no} 게시됨`;
        btnEl.disabled = false;
      }
      alert(
        `FITD Desk NOTE 탭에 팀 공유 안전 정제본(블룸버그 원시 시계열 · HS 관점 제외)이 업로드되었습니다!\n(No.${data.no} · GitHub Pages 반영까지 약 30~60초 소요)\n\n${data.url}`
      );
    } catch (err) {
      if (btnEl) {
        btnEl.textContent = origText;
        btnEl.disabled = false;
      }
      alert(`FITD Note 업로드 실패: ${err.message}`);
    }
  }

  async function deleteBbReport(report) {
    if (!report || !report.id) return;
    const title = maskBrand(report.report_title || report.id);
    if (!confirm(`이 BB 심층 리서치 보고서를 로컬 PC에서 삭제할까요?\n\n"${title}"`)) {
      return;
    }
    try {
      const res = await fetch(`${BB_BRIDGE}/reports/${encodeURIComponent(report.id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      state.bbActiveReport = null;
      await loadBbReports();
    } catch (err) {
      alert(`보고서 삭제 실패: ${err.message}`);
    }
  }

  function renderBbReport(report) {
    const container = $("bbReportContainer");
    if (!report) return;

    const execHtml = (report.executive_summary || []).length
      ? `<ul style="padding-left:18px;display:flex;flex-direction:column;gap:6px;font-size:13.8px;">
          ${report.executive_summary.map((x) => `<li>${escapeMarketHtml(x)}</li>`).join("")}
        </ul>`
      : "";

    const chartsObj = report.charts || { dates: [], series: {} };

    const sectionsHtml = (report.sections || [])
      .map((sec, idx) => {
        const deepBlocks = (sec.deep_analysis || [])
          .map(
            (b) => `
            <div class="bb-sub-block">
              <h4>${escapeMarketHtml(b.heading)}</h4>
              <p>${escapeMarketHtml(b.body)}</p>
              ${
                (b.key_points || []).length
                  ? `<ul>${b.key_points.map((k) => `<li>${escapeMarketHtml(k)}</li>`).join("")}</ul>`
                  : ""
              }
            </div>`
          )
          .join("");

        const timelineHtml = (sec.speaker_timeline || []).length
          ? `<div>
              <h4 style="font-size:13.5px;margin-bottom:8px;">🎙️ 인물 성향 · 과거 발언 변화 타임라인</h4>
              <div class="bb-timeline">
                ${sec.speaker_timeline
                  .map(
                    (tl) => `
                    <div class="bb-tl-item">
                      <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:3px;">
                        <strong>${escapeHtml(tl.date || "")} · ${escapeHtml(tl.speaker || "")}</strong>
                        <span class="badge badge-tier1">${escapeHtml(tl.stance || "")}</span>
                      </div>
                      <div style="color:var(--text-muted);">${escapeHtml(tl.quote_or_summary || "")}</div>
                    </div>`
                  )
                  .join("")}
              </div>
            </div>`
          : "";

        const evRows = (sec.bb_evidence_table || [])
          .map(
            (r) => `
            <tr>
              <td><strong>${escapeHtml(r.indicator)}</strong></td>
              <td>${escapeHtml(r.latest)}</td>
              <td>${escapeHtml(r.chg_5d)}</td>
              <td>${escapeHtml(r.chg_20d)}</td>
              <td>${escapeHtml(r.interpretation)}</td>
            </tr>`
          )
          .join("");

        const evidenceHtml = evRows
          ? `<div>
              <h4 style="font-size:13.5px;margin-bottom:8px;">📈 블룸버그 실데이터 근거</h4>
              <div class="data-table-wrap">
                <table class="data-table">
                  <thead><tr><th>지표</th><th>최신값</th><th>5D</th><th>20D</th><th>연구 해석</th></tr></thead>
                  <tbody>${evRows}</tbody>
                </table>
              </div>
            </div>`
          : "";

        const chartSvgs = (sec.chart_tickers || [])
          .map((tk) => renderSvgLineChart(tk, chartsObj.dates || [], (chartsObj.series || {})[tk]))
          .filter(Boolean)
          .join("");

        const chartsHtml = chartSvgs ? `<div class="bb-charts-grid">${chartSvgs}</div>` : "";

        const scenHtml = (sec.scenarios || []).length
          ? `<div>
              <h4 style="font-size:13.5px;margin-bottom:8px;">🧭 향후 시나리오 &amp; 관찰 변수</h4>
              <div class="bb-scenarios-grid">
                ${sec.scenarios
                  .map(
                    (sc) => `
                    <div class="bb-scenario-card">
                      <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
                        <strong>${escapeHtml(sc.name)}</strong>
                        <span class="radar-score">${escapeHtml(sc.probability || "")}</span>
                      </div>
                      <div style="color:var(--text-muted);margin-bottom:4px;"><strong>관찰 변수:</strong> ${escapeHtml(sc.trigger || "")}</div>
                      <div><strong>시장 함의:</strong> ${escapeHtml(sc.market_implication || "")}</div>
                    </div>`
                  )
                  .join("")}
              </div>
            </div>`
          : "";

        const refsHtml = (sec.web_references || []).length
          ? `<div>
              <h4 style="font-size:13.5px;margin-bottom:6px;">📚 외부 참고 문헌 · 공식 발언 · 보도</h4>
              <div class="bb-refs">
                ${sec.web_references
                  .map((rf) =>
                    rf.url
                      ? `<a href="${escapeHtml(rf.url)}" target="_blank" rel="noopener">• [${escapeHtml(rf.source || "Web")}] ${escapeHtml(rf.title || rf.url)} ↗</a>`
                      : `<span>• [${escapeHtml(rf.source || "Ref")}] ${escapeHtml(rf.title || "")}</span>`
                  )
                  .join("")}
              </div>
            </div>`
          : "";

        return `
          <article class="bb-section-card">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <h3 style="font-size:17px;">${idx + 1}. ${escapeHtml(sec.topic)}</h3>
              <span class="badge badge-tier0">${escapeHtml(sec.research_type || "심층 리서치")}</span>
            </div>
            <div class="bb-thesis-box">
              <strong>핵심 결론:</strong> ${escapeMarketHtml(sec.core_thesis || "")}
            </div>
            ${
              sec.telegram_consensus
                ? `<div class="bb-sub-block"><h4>💬 시장 논의 &amp; 주요 하우스 시각</h4><p style="margin-bottom:0;">${escapeMarketHtml(sec.telegram_consensus)}</p></div>`
                : ""
            }
            ${(() => {
              const icv = sec.ic_verdict;
              if (!icv || (!icv.alignment_status && !(icv.panel_scorecard || []).length)) return "";
              const alignMap = {
                FULL_ALIGNMENT: { lbl: "🟢 FULL ALIGNMENT (매크로·수급·퀀트·HS 일치)", cls: "ic-align-full" },
                TIMING_CONFLICT: { lbl: "🟡 TIMING CONFLICT (방향 일치 · 단기 모멘텀 타이밍 충돌)", cls: "ic-align-timing" },
                REGIME_DIVERGENCE: { lbl: "🔴 REGIME DIVERGENCE (패널 간 정면 충돌 · 리스크 주의)", cls: "ic-align-div" },
              };
              const am = alignMap[icv.alignment_status] || { lbl: `⚔️ ${icv.alignment_status || "IC 판정"}`, cls: "ic-align-timing" };
              const scRows = (icv.panel_scorecard || [])
                .map(
                  (ps) => `
                  <tr>
                    <td><strong>${escapeHtml(ps.panel)}</strong></td>
                    <td>${escapeHtml(ps.direction)}</td>
                    <td>${escapeHtml(ps.conviction)}</td>
                    <td>${escapeHtml(ps.weight_pct)}</td>
                    <td>${escapeHtml(ps.key_point)}</td>
                  </tr>`
                )
                .join("");
              const dvCards = (icv.debate_verdicts || [])
                .map(
                  (dv) => `
                  <div class="bb-scenario-card">
                    <div style="font-weight:700;margin-bottom:4px;">🥊 ${escapeHtml(dv.issue)}</div>
                    <div style="color:var(--text-muted);margin-bottom:3px;"><strong>발제:</strong> ${escapeHtml(dv.side_a)}</div>
                    <div style="color:var(--text-muted);margin-bottom:4px;"><strong>2R 반박:</strong> ${escapeHtml(dv.rebuttal)}</div>
                    <div><strong>⚖️ CIO 판정:</strong> ${escapeHtml(dv.cio_ruling)}</div>
                  </div>`
                )
                .join("");
              const tvs = icv.tactical_vs_structural || {};
              return `
                <div class="ic-verdict-box">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                    <h4 style="font-size:14px;margin:0;">⚔️ Quantamental 4-Panel IC 정렬도 &amp; 2라운드 교차 반박 판정</h4>
                    <span class="ic-align-pill ${am.cls}">${escapeHtml(am.lbl)}</span>
                  </div>
                  ${icv.alignment_headline ? `<p style="font-size:13.2px;font-weight:600;margin:0 0 10px;">${escapeHtml(icv.alignment_headline)}</p>` : ""}
                  ${
                    scRows
                      ? `<div class="data-table-wrap" style="margin-bottom:10px;">
                          <table class="data-table">
                            <thead><tr><th>전문 패널</th><th>방향성</th><th>확신도</th><th>레짐 가중치</th><th>핵심 논거</th></tr></thead>
                            <tbody>${scRows}</tbody>
                          </table>
                        </div>`
                      : ""
                  }
                  ${dvCards ? `<div class="bb-scenarios-grid" style="margin-bottom:10px;">${dvCards}</div>` : ""}
                  ${
                    tvs.short_term_1_2w || tvs.medium_term_1q || tvs.kill_switch
                      ? `<div class="ic-tactical-grid">
                          <div><strong>⏱️ 단기 전술 (1~2주):</strong> ${escapeHtml(tvs.short_term_1_2w || "-")}</div>
                          <div><strong>🏛️ 중기 구조 (1분기):</strong> ${escapeHtml(tvs.medium_term_1q || "-")}</div>
                          <div class="ic-kill-switch"><strong>🛑 Kill Switch (무효화 조건):</strong> ${escapeHtml(tvs.kill_switch || "-")}</div>
                        </div>`
                      : ""
                  }
                </div>`;
            })()}
            ${
              sec.rnr_lens_analysis
                ? `<div class="bb-sub-block" style="border-left:3px solid #a855f7;padding-left:12px;"><h4>🧠 HS 매크로 관점 렌즈 &amp; 핵심 반문</h4><p style="margin-bottom:0;">${escapeMarketHtml(sec.rnr_lens_analysis)}</p></div>`
                : ""
            }
            ${
              (sec.historical_rnr_parallels || []).length
                ? `<div>
                    <h4 style="font-size:13.5px;margin-bottom:8px;">🕰️ 과거 HS 유사 국면 &amp; 사후 복기 대조</h4>
                    <div class="bb-scenarios-grid">
                      ${sec.historical_rnr_parallels
                        .map(
                          (p) => `
                          <div class="bb-scenario-card">
                            <div style="display:flex;justify-content:space-between;gap:6px;margin-bottom:4px;">
                              <strong>${escapeHtml(p.past_topic || "")}</strong>
                              <span class="signal-sub">${escapeHtml(p.week_date || "")}</span>
                            </div>
                            <div style="color:var(--text-muted);margin-bottom:3px;"><strong>당시 HS 논리:</strong> ${escapeHtml(p.past_rnr_logic || "")}</div>
                            <div style="color:var(--text-muted);margin-bottom:3px;"><strong>사후 결과:</strong> ${escapeHtml(p.actual_bb_outcome || "")}</div>
                            <div><strong>현재 시사점:</strong> ${escapeHtml(p.lesson_for_now || "")}</div>
                          </div>`
                        )
                        .join("")}
                    </div>
                  </div>`
                : ""
            }
            ${deepBlocks}
            ${timelineHtml}
            ${evidenceHtml}
            ${chartsHtml}
            ${scenHtml}
            ${refsHtml}
          </article>`;
      })
      .join("");

    const snapRows = (report.bb_snapshot_table || [])
      .map(
        (s) => `
        <tr>
          <td><strong>${escapeHtml(s.label)}</strong> <small class="signal-sub">${escapeHtml(s.ticker)}</small></td>
          <td>${s.latest}</td>
          <td>${s.chg_1d ?? "-"}</td>
          <td>${s.chg_5d ?? "-"}</td>
          <td>${s.chg_20d ?? "-"}</td>
          <td>${s.z_20d ?? "-"}</td>
          <td>${s.pct_1y ?? "-"}%</td>
        </tr>`
      )
      .join("");

    const hasHsLens = (report.sections || []).some(
      (s) => (s.rnr_lens_analysis && s.rnr_lens_analysis.trim()) || (s.historical_rnr_parallels || []).length > 0
    );
    const hsBadgeHtml = hasHsLens
      ? `<span class="badge badge-tier0" style="margin-left:6px;">🧠 HS Brain v${escapeHtml(report.rnr_brain_meta?.version || 1)} (${escapeHtml(report.rnr_brain_meta?.weeks_covered || 119)}주)</span>`
      : "";
    const hasIc = Boolean(report.ic_debate_used) || (report.sections || []).some((s) => s.ic_verdict && s.ic_verdict.alignment_status);
    const icBadgeHtml = hasIc
      ? `<span class="badge badge-tier05" style="margin-left:6px;">⚔️ Quantamental IC · ${escapeHtml(report.ic_debate_meta?.regime_code || "4-Panel")}</span>`
      : "";
    const attachedRefs = report.attached_refs || [];
    const attachBadgeHtml = attachedRefs.length
      ? `<span class="badge badge-tier1" style="margin-left:6px;" title="${escapeHtml(attachedRefs.join(", "))}">📎 첨부 자료 ${attachedRefs.length}건 반영</span>`
      : "";

    const revNum = Number(report.revision || 1);
    const revBadgeHtml = revNum > 1 ? `<span class="badge badge-tier2" style="margin-left:6px;">v${revNum} 개정본</span>` : "";
    const revHistory = report.revision_history || [];
    const revHistoryHtml = revHistory.length
      ? `<details class="bb-sub-block" style="background:var(--bg);padding:10px 12px;border-radius:8px;border:1px solid var(--border);">
          <summary style="cursor:pointer;font-weight:700;font-size:13px;">📝 개정 이력 (${revHistory.length}회 · 의견/자료 보강 내역)</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;font-size:12.5px;">
            ${revHistory
              .slice()
              .reverse()
              .map(
                (rh) => `
                <div style="padding:8px 10px;border-radius:6px;background:var(--bg-card);border:1px solid var(--border);">
                  <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:3px;">
                    <strong>v${escapeHtml(rh.version)} 개정</strong>
                    <span class="signal-sub">${escapeHtml(rh.revised_at || "")} · ${escapeHtml(rh.model || "")}</span>
                  </div>
                  ${rh.user_feedback ? `<div style="color:var(--text-muted);margin-bottom:3px;"><strong>개진 의견:</strong> ${escapeMarketHtml(rh.user_feedback)}</div>` : ""}
                  ${(rh.added_refs || []).length ? `<div style="color:var(--text-muted);margin-bottom:3px;"><strong>추가 자료:</strong> ${escapeHtml(rh.added_refs.join(", "))}</div>` : ""}
                  <div><strong>반영 내용:</strong> ${escapeMarketHtml(rh.revision_note || "")}</div>
                </div>`
              )
              .join("")}
          </div>
        </details>`
      : "";

    const isOwner = state.isOwnerLocal !== false && !report.team_safe_view;
    container.innerHTML = `
      <article class="bb-section-card">
        <div class="bb-report-header-row">
          <div>
            <h2 style="font-size:19px;margin-bottom:4px;">${escapeMarketHtml(report.report_title)}</h2>
            <div class="signal-sub">
              생성 ${escapeHtml(report.created_at)} · 모델 <strong>${escapeHtml(report.model)}</strong> · ${
                isOwner
                  ? `Bloomberg 기준 ${escapeHtml(report.bb_as_of || "-")} · 로컬 전용 저장`
                  : "팀 공유 텍스트 전용 (원시 시계열 제외)"
              } ${revBadgeHtml}${hsBadgeHtml}${icBadgeHtml}${attachBadgeHtml}
            </div>
          </div>
          <div class="bb-export-actions">
            <button id="bbReviseReportBtn" type="button" class="btn btn-bb btn-sm" title="이 보고서에 본인 의견을 개진하거나 추가 PDF/텍스트 자료를 첨부해 개정">✏️ 의견 · 자료 보강</button>
            ${
              isOwner
                ? `<button id="bbPublishFitdBtn" type="button" class="btn btn-primary btn-sm" title="팀 공유 형식(블룸버그 원시 데이터 및 HS 관점 제외)으로 FITD Desk NOTE 탭에 게시">${
                    report.fitd_note_published?.no
                      ? `✅ FITD Note #${escapeHtml(report.fitd_note_published.no)} 갱신`
                      : "📤 FITD Note 업로드"
                  }</button>`
                : ""
            }
            <button id="bbExportMdBtn" type="button" class="btn btn-secondary btn-sm" title="텍스트 연구 보고서 마크다운(.md) 저장">📝 마크다운 저장</button>
            <button id="bbExportPdfBtn" type="button" class="btn btn-secondary btn-sm" title="텍스트 연구 보고서 PDF 인쇄·저장">🖨️ PDF 저장</button>
            ${
              isOwner
                ? `<button id="bbDeleteReportBtn" type="button" class="btn btn-ghost danger-text btn-sm" title="현재 보고서를 로컬 PC에서 삭제">🗑️ 삭제</button>`
                : ""
            }
          </div>
        </div>
        <div>
          <h3 style="font-size:14.5px;color:var(--primary);margin-bottom:8px;">Executive Summary</h3>
          ${execHtml}
        </div>
        ${revHistoryHtml}
      </article>
      ${sectionsHtml}
      ${
        snapRows
          ? `<details class="bb-section-card">
              <summary style="cursor:pointer;font-weight:700;font-size:14px;">📊 부록: 블룸버그 핵심 FICC 22개 지표 스냅샷 펼쳐보기</summary>
              <div class="data-table-wrap" style="margin-top:12px;">
                <table class="data-table">
                  <thead><tr><th>자산</th><th>최신</th><th>1D</th><th>5D</th><th>20D</th><th>Z(20D)</th><th>1Y 백분위</th></tr></thead>
                  <tbody>${snapRows}</tbody>
                </table>
              </div>
            </details>`
          : ""
      }
    `;

    const revBtn = container.querySelector("#bbReviseReportBtn");
    if (revBtn) revBtn.addEventListener("click", () => openBbReviseModal(report));
    const pubBtn = container.querySelector("#bbPublishFitdBtn");
    if (pubBtn) pubBtn.addEventListener("click", () => publishBbReportToFitd(report, pubBtn));
    const mdBtn = container.querySelector("#bbExportMdBtn");
    if (mdBtn) mdBtn.addEventListener("click", () => downloadBbReportMarkdown(report));
    const pdfBtn = container.querySelector("#bbExportPdfBtn");
    if (pdfBtn) pdfBtn.addEventListener("click", () => exportBbReportPdf(report));
    const delBtn = container.querySelector("#bbDeleteReportBtn");
    if (delBtn) delBtn.addEventListener("click", () => deleteBbReport(report));
  }

  state.bbRefFiles = [];
  state.bbReviseFiles = [];
  state.bbReviseTargetId = null;

  function renderBbReviseChips() {
    const listEl = $("bbReviseFilesList");
    if (!listEl) return;
    if (!state.bbReviseFiles.length) {
      listEl.innerHTML = "";
      return;
    }
    listEl.innerHTML = state.bbReviseFiles
      .map((f, idx) => {
        const kb = f.size >= 1024 * 1024 ? `${(f.size / (1024 * 1024)).toFixed(1)}MB` : `${Math.max(1, Math.round(f.size / 1024))}KB`;
        return `<span class="bb-ref-chip">📄 ${escapeHtml(f.name)} <small>(${kb})</small> <button type="button" data-remove-rev-ref="${idx}" aria-label="제거">✕</button></span>`;
      })
      .join("");
  }

  function openBbReviseModal(report) {
    if (!report || !report.id) return;
    state.bbReviseTargetId = report.id;
    state.bbReviseFiles = [];
    renderBbReviseChips();
    if ($("bbReviseFeedback")) $("bbReviseFeedback").value = "";
    if ($("bbReviseRefText")) $("bbReviseRefText").value = "";
    if ($("bbReviseFiles")) $("bbReviseFiles").value = "";
    const v = Number(report.revision || 1);
    if ($("bbReviseTargetLabel")) {
      $("bbReviseTargetLabel").textContent = `대상 보고서 (현재 v${v}): ${maskMarket(report.report_title || report.id)}`;
    }
    const modeWrap = $("bbReviseModeWrap");
    if (modeWrap) {
      if (state.isOwnerLocal === false) {
        if ($("bbReviseMode")) $("bbReviseMode").value = "new_copy";
        modeWrap.classList.add("hidden");
      } else {
        modeWrap.classList.remove("hidden");
      }
    }
    openModal("bbReviseModal");
  }

  async function submitBbRevision() {
    const rid = state.bbReviseTargetId || state.bbActiveReport?.id;
    if (!rid) return;
    const feedback = ($("bbReviseFeedback")?.value || "").trim();
    const refText = ($("bbReviseRefText")?.value || "").trim();
    if (!feedback && !state.bbReviseFiles.length && !refText) {
      alert("의견을 입력하거나 추가 참고 자료(PDF/텍스트)를 첨부해 주세요.");
      return;
    }

    let encodedFiles = [];
    try {
      for (const f of state.bbReviseFiles.slice(0, 5)) {
        if (f.size > 16 * 1024 * 1024) {
          alert(`파일 크기가 16MB를 초과하여 제외됩니다: ${f.name}`);
          continue;
        }
        const b64 = await readFileAsBase64(f);
        encodedFiles.push({ name: f.name, content_b64: b64 });
      }
    } catch (err) {
      alert(err.message);
      return;
    }

    const model = $("bbReviseModel")?.value || "gemini-4-neon-high";
    const saveMode = state.isOwnerLocal === false ? "new_copy" : ($("bbReviseMode")?.value || "overwrite");

    state.bbReviseFiles = [];
    renderBbReviseChips();
    closeModal("bbReviseModal");
    switchDeskView("bb");

    const box = $("bbProgressBox");
    box.classList.remove("hidden");
    $("bbProgressStep").textContent = "보고서 의견·자료 개정 요청 중...";
    $("bbProgressLogs").textContent = "";

    try {
      const res = await fetch(`${BB_BRIDGE}/reports/${encodeURIComponent(rid)}/revise`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          feedback,
          model,
          save_mode: saveMode,
          ref_files: encodedFiles,
          ref_text: refText,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      pollBbJob(data.job_id);
    } catch (err) {
      $("bbProgressStep").textContent = `개정 실패: ${err.message}`;
    }
  }

  function renderBbRefChips() {
    const listEl = $("bbRefFilesList");
    if (!listEl) return;
    if (!state.bbRefFiles.length) {
      listEl.innerHTML = "";
      return;
    }
    listEl.innerHTML = state.bbRefFiles
      .map((f, idx) => {
        const kb = f.size >= 1024 * 1024 ? `${(f.size / (1024 * 1024)).toFixed(1)}MB` : `${Math.max(1, Math.round(f.size / 1024))}KB`;
        return `<span class="bb-ref-chip">📄 ${escapeHtml(f.name)} <small>(${kb})</small> <button type="button" data-remove-ref="${idx}" aria-label="제거">✕</button></span>`;
      })
      .join("");
  }

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ""));
      fr.onerror = () => reject(new Error(`파일 읽기 실패: ${file.name}`));
      fr.readAsDataURL(file);
    });
  }

  async function startBbResearch() {
    const selected = Array.from(document.querySelectorAll("input[name='bbTopicChk']:checked")).map((el) => el.value);
    const custom = ($("bbCustomTopic").value || "").trim();
    if (custom) selected.unshift(custom);

    if (!selected.length) {
      alert("연구할 주제를 1개 이상 선택하거나 직접 입력해 주세요.");
      return;
    }

    const model = $("bbModelSelect").value || "gemini-4-neon-high";
    const useRnrLens = Boolean($("bbUseRnrLens") && !$("bbUseRnrLens").disabled && $("bbUseRnrLens").checked);
    const useIcDebate = Boolean($("bbUseIcDebate") && !$("bbUseIcDebate").disabled && $("bbUseIcDebate").checked);
    const autoPublishFitd = Boolean($("bbAutoPublishFitd") && $("bbAutoPublishFitd").checked && state.isOwnerLocal !== false);
    const refText = ($("bbRefText")?.value || "").trim();

    let encodedFiles = [];
    try {
      for (const f of state.bbRefFiles.slice(0, 5)) {
        if (f.size > 16 * 1024 * 1024) {
          alert(`파일 크기가 16MB를 초과하여 제외됩니다: ${f.name}`);
          continue;
        }
        const b64 = await readFileAsBase64(f);
        encodedFiles.push({ name: f.name, content_b64: b64 });
      }
    } catch (fErr) {
      alert(fErr.message);
      return;
    }

    state.bbRefFiles = [];
    renderBbRefChips();
    if ($("bbRefText")) $("bbRefText").value = "";
    if ($("bbRefFiles")) $("bbRefFiles").value = "";

    closeModal("bbModal");
    switchDeskView("bb");

    const box = $("bbProgressBox");
    box.classList.remove("hidden");
    $("bbProgressStep").textContent = "로컬 심층 리서치 에이전트 시작 요청 중...";
    $("bbProgressLogs").textContent = "";

    try {
      const res = await fetch(`${BB_BRIDGE}/research/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topics: selected.slice(0, 4),
          model,
          use_rnr_lens: useRnrLens,
          use_ic_debate: useIcDebate,
          auto_publish_fitd: autoPublishFitd,
          ref_files: encodedFiles,
          ref_text: refText,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      pollBbJob(json.job_id);
    } catch (err) {
      $("bbProgressStep").textContent = `시작 실패: ${err.message}`;
    }
  }

  function pollBbJob(jobId) {
    if (state.bbPollTimer) clearInterval(state.bbPollTimer);
    state.bbPollTimer = setInterval(async () => {
      try {
        const res = await fetch(`${BB_BRIDGE}/research/status/${encodeURIComponent(jobId)}`, { cache: "no-store" });
        if (res.status === 404) {
          clearInterval(state.bbPollTimer);
          state.bbPollTimer = null;
          $("bbProgressStep").textContent = "⚠️ 브리지 서버가 재시작되어 이전 작업 추적이 중단되었습니다. 최신 목록을 확인하거나 다시 실행해 주세요.";
          await loadBbReports();
          return;
        }
        if (!res.ok) return;
        const job = await res.json();
        $("bbProgressStep").textContent = maskBrand(job.step || "연구 진행 중...");
        $("bbProgressLogs").textContent = maskBrand((job.logs || []).join("\n"));
        $("bbProgressLogs").scrollTop = $("bbProgressLogs").scrollHeight;

        if (job.status === "done") {
          clearInterval(state.bbPollTimer);
          state.bbPollTimer = null;
          setTimeout(() => $("bbProgressBox").classList.add("hidden"), 2500);
          if (job.report) {
            state.bbActiveReport = job.report;
            renderBbReport(job.report);
          }
          await loadBbReports(job.report_id);
        } else if (job.status === "error") {
          clearInterval(state.bbPollTimer);
          state.bbPollTimer = null;
          $("bbProgressStep").textContent = `❌ 오류: ${job.error || "연구 실행 실패"}`;
        }
      } catch {
        // retry next tick
      }
    }, 3000);
  }

  function renderSettingsRoomList(rooms) {
    const el = $("settingsRoomList");
    if (!rooms.length) {
      el.innerHTML = `<div style="padding:12px;color:var(--text-muted);font-size:12.5px;">첫 동기화 이후 스캔된 방 목록이 표시됩니다.</div>`;
      return;
    }
    el.innerHTML = rooms
      .map(
        (r) => `
        <div class="room-id-row">
          <span>${roomTypeIcon(r.type)} [${escapeHtml((r.tier || "T3").toUpperCase())}] ${escapeHtml(r.name)} <small style="color:var(--text-dim);">(${r.item_count}건)</small></span>
          <button class="room-id-code" data-copy-id="${escapeHtml(r.id)}" title="클릭해서 ID 복사">${escapeHtml(r.id)} 📋</button>
        </div>`
      )
      .join("");
  }

  // GitHub Actions Trigger & Polling
  function showProgress(text, runUrl = null, spinning = true) {
    const bar = $("progressBar");
    bar.classList.remove("hidden");
    $("progressText").textContent = text;
    bar.querySelector(".spinner").classList.toggle("hidden", !spinning);
    const link = $("progressRunLink");
    if (runUrl) {
      link.href = runUrl;
      link.classList.remove("hidden");
    } else {
      link.classList.add("hidden");
    }
  }

  async function triggerGitHubUpdate(mode, days) {
    const cfg = getGitHubConfig();
    if (!state.localGhSyncReady && (window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost")) {
      await checkBbBridgeHealth();
    }
    const useLocalBridge = Boolean(state.localGhSyncReady);
    if (!useLocalBridge && !cfg.pat) {
      openModal("settingsModal");
      return;
    }

    closeModal("updateModal");
    showProgress(
      useLocalBridge
        ? "로컬 브리지(PC 환경변수)로 GitHub Actions 실행을 요청하는 중..."
        : "GitHub Actions 워크플로 실행을 요청하는 중...",
      null,
      true
    );

    const dispatchTime = Date.now() - 5000;

    try {
      if (useLocalBridge) {
        const res = await fetch(`${BB_BRIDGE}/gh/dispatch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode, days: String(days) }),
        });
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || `HTTP ${res.status}`);
        }
        showProgress("업데이트 요청 완료! 클라우드 실행 상태를 확인하는 중...", null, true);
        pollWorkflowRun(cfg, null, dispatchTime, true);
        return;
      }

      const headers = {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${cfg.pat}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      };
      const dispatchUrl = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/actions/workflows/${WORKFLOW_FILE}/dispatches`;
      const res = await fetch(dispatchUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          ref: "main",
          inputs: { mode, days: String(days) },
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`HTTP ${res.status} — 토큰 권한(Actions: Read & write)과 저장소 이름을 확인하세요. (${errText.slice(0, 120)})`);
      }

      showProgress("업데이트 요청 완료! 클라우드 실행 상태를 확인하는 중...", null, true);
      pollWorkflowRun(cfg, headers, dispatchTime, false);
    } catch (err) {
      showProgress(`업데이트 요청 실패: ${err.message}`, null, false);
    }
  }

  function pollWorkflowRun(cfg, headers, dispatchTime, useLocalBridge = false) {
    if (state.pollTimer) clearInterval(state.pollTimer);
    let attempts = 0;

    state.pollTimer = setInterval(async () => {
      attempts += 1;
      if (attempts > 90) {
        clearInterval(state.pollTimer);
        showProgress("실행 시간이 길어지고 있습니다. GitHub Actions에서 상태를 확인해 주세요.", null, false);
        return;
      }

      try {
        const runsUrl = useLocalBridge
          ? `${BB_BRIDGE}/gh/runs`
          : `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/actions/workflows/${WORKFLOW_FILE}/runs?per_page=3`;
        const res = await fetch(runsUrl, useLocalBridge ? { cache: "no-store" } : { headers, cache: "no-store" });
        if (!res.ok) return;
        const json = await res.json();
        const latest = (json.workflow_runs || []).find(
          (r) => new Date(r.created_at).getTime() >= dispatchTime
        );

        if (!latest) return;

        if (latest.status === "queued") {
          showProgress("GitHub 클라우드 서버 할당 대기 중...", latest.html_url, true);
        } else if (latest.status === "in_progress") {
          showProgress("텔레그램 티어별 수집 · 멀티모달 분석 · FICC 시그널 생성 중...", latest.html_url, true);
        } else if (latest.status === "completed") {
          clearInterval(state.pollTimer);
          if (latest.conclusion === "success") {
            const waitMs = useLocalBridge ? 3000 : 25000;
            showProgress(
              useLocalBridge
                ? "분석 완료! 최신 데이터를 불러오는 중..."
                : "분석 완료! GitHub Pages 배포 반영 대기 중 (약 25초)...",
              latest.html_url,
              true
            );
            setTimeout(async () => {
              await loadData(true);
              showProgress("✅ 최신 FICC 인사이트와 시그널이 대시보드에 반영되었습니다!", latest.html_url, false);
            }, waitMs);
          } else {
            showProgress(`❌ 실행이 '${latest.conclusion}' 상태로 종료되었습니다. 로그를 확인해 주세요.`, latest.html_url, false);
          }
        }
      } catch {
        // 일시적 네트워크 오류 무시
      }
    }, 5000);
  }

  // Modals & Mobile Drawer
  function openModal(id) {
    const cfg = getGitHubConfig();
    if (id === "updateModal") {
      const canSync = Boolean(cfg.pat || state.localGhSyncReady);
      $("patWarningBox").classList.toggle("hidden", canSync);
      $("confirmUpdateBtn").disabled = !canSync;
      $("directActionsLink").href = `https://github.com/${cfg.owner}/${cfg.repo}/actions/workflows/${WORKFLOW_FILE}`;
      if (!canSync) {
        checkBbBridgeHealth().then((h) => {
          if (h && h.gh_sync_ready) {
            $("patWarningBox").classList.add("hidden");
            $("confirmUpdateBtn").disabled = false;
          }
        });
      }
    } else if (id === "settingsModal") {
      $("cfgOwner").value = cfg.owner;
      $("cfgRepo").value = cfg.repo;
      $("cfgPat").value = cfg.pat;
      $("cfgGeminiKey").value = cfg.geminiKey;
    }
    $(id).classList.remove("hidden");
  }

  function closeModal(id) {
    $(id).classList.add("hidden");
  }

  function closeMobileSidebar() {
    $("sidebar").classList.remove("open");
    $("sidebarBackdrop").classList.add("hidden");
  }

  // Event Wiring
  function bindEvents() {
    $("themeToggleBtn").addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme") || "dark";
      applyTheme(cur === "dark" ? "light" : "dark");
    });

    $("mobileMenuBtn").addEventListener("click", () => {
      $("sidebar").classList.toggle("open");
      $("sidebarBackdrop").classList.toggle("hidden");
    });
    $("sidebarBackdrop").addEventListener("click", closeMobileSidebar);

    document.querySelectorAll(".desk-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchDeskView(btn.dataset.view));
    });

    $("tabTree").addEventListener("click", () => {
      state.navMode = "tree";
      renderSidebar();
    });
    $("tabRooms").addEventListener("click", () => {
      state.navMode = "rooms";
      renderSidebar();
    });

    $("selectAllBtn").addEventListener("click", () => {
      state.selected = { type: "all", l1: null, l2: null, roomId: null, label: "전체 인사이트" };
      state.selectedAsset = "all";
      switchDeskView("feed");
      renderWatchlistStrip();
      renderSidebar();
      renderCards();
      closeMobileSidebar();
    });

    $("expandAllBtn").addEventListener("click", () => {
      (state.data?.tree || []).forEach((l1) => state.expandedL1.add(l1.id));
      renderSidebar();
    });

    $("collapseAllBtn").addEventListener("click", () => {
      state.expandedL1.clear();
      renderSidebar();
    });

    $("treeNav").addEventListener("click", (e) => {
      const toggleEl = e.target.closest("[data-action='toggle-l1']");
      if (toggleEl) {
        e.stopPropagation();
        const l1 = toggleEl.dataset.l1;
        if (state.expandedL1.has(l1)) state.expandedL1.delete(l1);
        else state.expandedL1.add(l1);
        renderSidebar();
        return;
      }

      const row = e.target.closest("[data-action]");
      if (!row) return;
      const action = row.dataset.action;

      if (action === "select-all") {
        state.selected = { type: "all", l1: null, l2: null, roomId: null, label: "전체 인사이트" };
      } else if (action === "select-l1") {
        state.expandedL1.add(row.dataset.l1);
        state.selected = { type: "l1", l1: row.dataset.l1, l2: null, roomId: null, label: row.dataset.label };
      } else if (action === "select-l2") {
        state.selected = {
          type: "l2",
          l1: row.dataset.l1,
          l2: row.dataset.l2,
          roomId: null,
          label: row.dataset.label,
        };
      } else if (action === "select-room") {
        state.selected = {
          type: "room",
          l1: null,
          l2: null,
          roomId: row.dataset.roomId,
          label: row.dataset.label,
        };
      }
      switchDeskView("feed");
      renderSidebar();
      renderCards();
      closeMobileSidebar();
    });

    $("watchlistStrip").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-asset]");
      if (!chip) return;
      state.selectedAsset = chip.dataset.asset;
      renderWatchlistStrip();
      renderCards();
    });

    $("signalsContainer").addEventListener("click", (e) => {
      const card = e.target.closest("[data-jump-asset]");
      if (!card) return;
      state.selected = { type: "all", l1: null, l2: null, roomId: null, label: "전체 인사이트" };
      state.selectedAsset = card.dataset.jumpAsset;
      switchDeskView("feed");
      renderWatchlistStrip();
      renderSidebar();
      renderCards();
    });

    $("weeklySelect").addEventListener("change", (e) => {
      state.selectedWeekIdx = Number(e.target.value) || 0;
      renderWeeklyDesk();
    });

    document.querySelectorAll(".qa-chip").forEach((btn) => {
      btn.addEventListener("click", () => runResearchQa(btn.dataset.qa));
    });
    $("qaSubmitBtn").addEventListener("click", () => runResearchQa());
    $("qaInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        runResearchQa();
      }
    });
    if ($("qaNewThreadBtn")) $("qaNewThreadBtn").addEventListener("click", createNewQaThread);
    if ($("qaDistillBtn")) $("qaDistillBtn").addEventListener("click", distillActiveQaThread);
    if ($("qaPromoteBbBtn")) $("qaPromoteBbBtn").addEventListener("click", promoteQaThreadToBb);
    if ($("qaToggleMemoryBtn")) {
      $("qaToggleMemoryBtn").addEventListener("click", () => {
        state.qaMemoryOpen = !state.qaMemoryOpen;
        $("qaToggleMemoryBtn").textContent = state.qaMemoryOpen ? "접기" : "보기";
        renderQaMemories();
      });
    }
    if ($("qaThreadList")) {
      $("qaThreadList").addEventListener("click", (e) => {
        const delBtn = e.target.closest("[data-qa-del-tid]");
        if (delBtn) {
          e.stopPropagation();
          deleteQaThread(delBtn.dataset.qaDelTid);
          return;
        }
        const row = e.target.closest("[data-qa-tid]");
        if (row) openQaThread(row.dataset.qaTid);
      });
    }
    if ($("qaMemoryList")) {
      $("qaMemoryList").addEventListener("click", (e) => {
        const delBtn = e.target.closest("[data-qa-del-mid]");
        if (delBtn) deleteQaMemory(delBtn.dataset.qaDelMid);
      });
    }
    if ($("qaRefFiles")) {
      $("qaRefFiles").addEventListener("change", (e) => {
        addQaRefFiles(e.target.files);
        e.target.value = "";
      });
    }
    if ($("qaRefFilesList")) {
      $("qaRefFilesList").addEventListener("click", (e) => {
        const rm = e.target.closest("[data-remove-qa-ref]");
        if (!rm) return;
        const idx = Number(rm.dataset.removeQaRef);
        if (!Number.isNaN(idx)) {
          state.qaRefFiles.splice(idx, 1);
          renderQaRefChips();
        }
      });
    }
    if ($("qaComposerWrap")) {
      const wrap = $("qaComposerWrap");
      wrap.addEventListener("dragover", (e) => {
        e.preventDefault();
        wrap.classList.add("drag-over");
      });
      wrap.addEventListener("dragleave", () => wrap.classList.remove("drag-over"));
      wrap.addEventListener("drop", (e) => {
        e.preventDefault();
        wrap.classList.remove("drag-over");
        if (e.dataTransfer?.files?.length) addQaRefFiles(e.dataTransfer.files);
      });
    }

    $("searchInput").addEventListener("input", (e) => {
      state.search = e.target.value;
      $("clearSearchBtn").classList.toggle("hidden", !state.search);
      if (state.activeView !== "feed") switchDeskView("feed");
      renderCards();
    });

    $("clearSearchBtn").addEventListener("click", () => {
      state.search = "";
      $("searchInput").value = "";
      $("clearSearchBtn").classList.add("hidden");
      renderCards();
    });

    document.addEventListener("keydown", (e) => {
      const tag = document.activeElement?.tagName;
      if (e.key === "/" && tag !== "INPUT" && tag !== "TEXTAREA") {
        e.preventDefault();
        $("searchInput").focus();
      } else if (e.key === "Escape") {
        closeModal("updateModal");
        closeModal("settingsModal");
        closeModal("bbModal");
        closeMobileSidebar();
      }
    });

    $("tierFilter").addEventListener("change", (e) => {
      state.tierFilter = e.target.value;
      renderCards();
    });
    $("periodFilter").addEventListener("change", (e) => {
      state.periodDays = e.target.value;
      renderCards();
    });
    $("importanceFilter").addEventListener("change", (e) => {
      state.importance = e.target.value;
      renderCards();
    });
    $("onlyNewFilter").addEventListener("change", (e) => {
      state.onlyNew = e.target.checked;
      renderCards();
    });
    $("onlyDeltaFilter").addEventListener("change", (e) => {
      state.onlyDelta = e.target.checked;
      renderCards();
    });
    $("sortSelect").addEventListener("change", (e) => {
      state.sort = e.target.value;
      renderCards();
    });

    $("toggleBriefBtn").addEventListener("click", () => {
      state.briefCollapsed = !state.briefCollapsed;
      renderBrief(state.data?.daily_brief || []);
    });

    $("cardsContainer").addEventListener("click", (e) => {
      const tagBtn = e.target.closest("[data-tag]");
      if (tagBtn) {
        state.search = tagBtn.dataset.tag;
        $("searchInput").value = state.search;
        $("clearSearchBtn").classList.remove("hidden");
        renderCards();
        return;
      }
      const exBtn = e.target.closest("[data-toggle-excerpt]");
      if (exBtn) {
        const box = $(`excerpt-${exBtn.dataset.toggleExcerpt}`);
        if (box) {
          const hidden = box.classList.toggle("hidden");
          exBtn.textContent = hidden ? "원문 발췌 보기 ▾" : "원문 발췌 접기 ▴";
        }
      }
    });

    $("updateBtn").addEventListener("click", () => openModal("updateModal"));
    $("bbResearchBtn").addEventListener("click", openBbModal);
    $("bbNewResearchBtn").addEventListener("click", openBbModal);
    $("bbReloadTopicsBtn").addEventListener("click", () => loadBbTopics(true));
    $("bbStartBtn").addEventListener("click", startBbResearch);
    $("bbReportSelect").addEventListener("change", (e) => loadBbReportDetail(e.target.value));
    if ($("bbRefFiles")) {
      $("bbRefFiles").addEventListener("change", (e) => {
        const picked = Array.from(e.target.files || []);
        picked.forEach((f) => {
          if (state.bbRefFiles.length < 5 && !state.bbRefFiles.some((x) => x.name === f.name && x.size === f.size)) {
            state.bbRefFiles.push(f);
          }
        });
        e.target.value = "";
        renderBbRefChips();
      });
    }
    if ($("bbRefFilesList")) {
      $("bbRefFilesList").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-remove-ref]");
        if (!btn) return;
        const idx = Number(btn.dataset.removeRef);
        if (!Number.isNaN(idx)) {
          state.bbRefFiles.splice(idx, 1);
          renderBbRefChips();
        }
      });
    }
    if ($("bbReviseFiles")) {
      $("bbReviseFiles").addEventListener("change", (e) => {
        const picked = Array.from(e.target.files || []);
        picked.forEach((f) => {
          if (state.bbReviseFiles.length < 5 && !state.bbReviseFiles.some((x) => x.name === f.name && x.size === f.size)) {
            state.bbReviseFiles.push(f);
          }
        });
        e.target.value = "";
        renderBbReviseChips();
      });
    }
    if ($("bbReviseFilesList")) {
      $("bbReviseFilesList").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-remove-rev-ref]");
        if (!btn) return;
        const idx = Number(btn.dataset.removeRevRef);
        if (!Number.isNaN(idx)) {
          state.bbReviseFiles.splice(idx, 1);
          renderBbReviseChips();
        }
      });
    }
    if ($("bbSubmitReviseBtn")) {
      $("bbSubmitReviseBtn").addEventListener("click", submitBbRevision);
    }
    $("settingsBtn").addEventListener("click", () => openModal("settingsModal"));
    $("progressDismissBtn").addEventListener("click", () => $("progressBar").classList.add("hidden"));

    document.querySelectorAll(".close-modal").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.close));
    });

    $("confirmUpdateBtn").addEventListener("click", () => {
      const checked = document.querySelector("input[name='syncOption']:checked");
      const [mode, days] = (checked?.value || "incremental:3").split(":");
      triggerGitHubUpdate(mode, days);
    });

    $("saveSettingsBtn").addEventListener("click", () => {
      const owner = $("cfgOwner").value.trim() || DEFAULT_OWNER;
      const repo = $("cfgRepo").value.trim() || DEFAULT_REPO;
      const pat = $("cfgPat").value.trim();
      const geminiKey = $("cfgGeminiKey").value.trim();
      localStorage.setItem(STORAGE_KEYS.owner, owner);
      localStorage.setItem(STORAGE_KEYS.repo, repo);
      if (pat) localStorage.setItem(STORAGE_KEYS.pat, pat);
      if (geminiKey) localStorage.setItem(STORAGE_KEYS.geminiKey, geminiKey);
      updateQaKeyBanner();
      closeModal("settingsModal");
    });

    $("clearPatBtn").addEventListener("click", () => {
      localStorage.removeItem(STORAGE_KEYS.pat);
      localStorage.removeItem(STORAGE_KEYS.geminiKey);
      $("cfgPat").value = "";
      $("cfgGeminiKey").value = "";
      updateQaKeyBanner();
    });

    $("settingsRoomList").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-copy-id]");
      if (!btn) return;
      const id = btn.dataset.copyId;
      try {
        await navigator.clipboard.writeText(id);
        const orig = btn.textContent;
        btn.textContent = "복사됨 ✓";
        setTimeout(() => (btn.textContent = orig), 1200);
      } catch {
        // clipboard fallback ignored
      }
    });

    // === 전략 쿠킹 데스크 이벤트 ===
    document.querySelectorAll(".cook-subtab").forEach((btn) => {
      btn.addEventListener("click", () => switchCookSubTab(btn.dataset.cookTab));
    });
    if ($("cookMorningRunBtn")) {
      $("cookMorningRunBtn").addEventListener("click", startCookMorning1P);
    }
    if ($("cookMorningSelect")) {
      $("cookMorningSelect").addEventListener("change", (e) => {
        if (e.target.value) loadCookMorningDetail(e.target.value);
      });
    }
    if ($("cookRefreshBtn")) {
      $("cookRefreshBtn").addEventListener("click", () => loadCookScan(true));
    }
    if ($("cookAiPricingBtn")) {
      $("cookAiPricingBtn").addEventListener("click", runCookAiPricing);
    }
    if ($("cookMoverTabs")) {
      $("cookMoverTabs").addEventListener("click", (e) => {
        const pill = e.target.closest("[data-mover-cat]");
        if (!pill) return;
        state.cookMoverCat = pill.dataset.moverCat;
        $("cookMoverTabs").querySelectorAll(".cook-pill").forEach((b) => b.classList.toggle("active", b === pill));
        renderCookMovers();
      });
    }
    if ($("cookBatchDiagBtn")) {
      $("cookBatchDiagBtn").addEventListener("click", () => startCookDiagnosis([]));
    }
    if ($("cookStrengthPeriodTabs")) {
      $("cookStrengthPeriodTabs").addEventListener("click", (e) => {
        const pill = e.target.closest("[data-str-period]");
        if (!pill) return;
        state.cookStrPeriod = pill.dataset.strPeriod;
        $("cookStrengthPeriodTabs").querySelectorAll(".cook-pill").forEach((b) => b.classList.toggle("active", b === pill));
        renderCookStrengthMap();
      });
    }
    if ($("cookDislocWindowTabs")) {
      $("cookDislocWindowTabs").addEventListener("click", (e) => {
        const pill = e.target.closest("[data-disloc-win]");
        if (!pill) return;
        state.cookDislocWin = pill.dataset.dislocWin;
        $("cookDislocWindowTabs").querySelectorAll(".cook-pill").forEach((b) => b.classList.toggle("active", b === pill));
        renderCookDislocation();
        if (state.cookDislocChartPair) openCookDislocChart(state.cookDislocChartPair);
      });
    }
    if ($("cookDislocTenorTabs")) {
      $("cookDislocTenorTabs").addEventListener("click", (e) => {
        const pill = e.target.closest("[data-disloc-ten]");
        if (!pill) return;
        state.cookDislocTenor = pill.dataset.dislocTen;
        $("cookDislocTenorTabs").querySelectorAll(".cook-pill").forEach((b) => b.classList.toggle("active", b === pill));
        renderCookDislocation();
        if (state.cookDislocChartPair) openCookDislocChart(state.cookDislocChartPair);
      });
    }
    if ($("cookDislocFilters")) {
      $("cookDislocFilters").addEventListener("click", (e) => {
        const pill = e.target.closest("[data-disloc-flt]");
        if (!pill) return;
        state.cookDislocFilter = pill.dataset.dislocFlt;
        $("cookDislocFilters").querySelectorAll(".cook-pill").forEach((b) => b.classList.toggle("active", b === pill));
        renderCookDislocation();
      });
    }
    if ($("cookGroupFilters")) {
      $("cookGroupFilters").addEventListener("click", (e) => {
        const pill = e.target.closest("[data-cook-group]");
        if (!pill) return;
        state.cookGroup = pill.dataset.cookGroup;
        $("cookGroupFilters").querySelectorAll(".cook-pill").forEach((b) => b.classList.toggle("active", b === pill));
        renderCookMatrix();
      });
    }
    if ($("cookFxFilters")) {
      $("cookFxFilters").addEventListener("click", (e) => {
        const pill = e.target.closest("[data-cook-fx]");
        if (!pill) return;
        state.cookFxFilter = pill.dataset.cookFx;
        $("cookFxFilters").querySelectorAll(".cook-pill").forEach((b) => b.classList.toggle("active", b === pill));
        renderCookFx45();
      });
    }
    if ($("cookFxSort")) {
      $("cookFxSort").addEventListener("change", (e) => {
        state.cookFxSort = e.target.value;
        renderCookFx45();
      });
    }
    if ($("cookSpreadFilters")) {
      $("cookSpreadFilters").addEventListener("click", (e) => {
        const pill = e.target.closest("[data-cook-sp]");
        if (!pill) return;
        state.cookSpFilter = pill.dataset.cookSp;
        $("cookSpreadFilters").querySelectorAll(".cook-pill").forEach((b) => b.classList.toggle("active", b === pill));
        renderCookSpreads();
      });
    }
    if ($("cookSpreadSort")) {
      $("cookSpreadSort").addEventListener("change", (e) => {
        state.cookSpSort = e.target.value;
        renderCookSpreads();
      });
    }
    if ($("cookEventRunBtn")) {
      $("cookEventRunBtn").addEventListener("click", startCookEventMatrix);
    }
    if ($("cookEventInput")) {
      $("cookEventInput").addEventListener("keydown", (e) => {
        if (e.key === "Enter") startCookEventMatrix();
      });
    }
    if ($("cookEventHistory")) {
      $("cookEventHistory").addEventListener("change", (e) => {
        if (e.target.value) loadCookHistoryDetail(e.target.value, "event");
      });
    }
    if ($("cookExprChips")) {
      $("cookExprChips").addEventListener("click", (e) => {
        const chip = e.target.closest("[data-expr-preset]");
        if (!chip) return;
        $("cookExprInput").value = chip.dataset.exprPreset;
        $("cookExprInput").focus();
      });
    }
    if ($("cookExprRunBtn")) {
      $("cookExprRunBtn").addEventListener("click", startCookExpression);
    }
    if ($("cookExprInput")) {
      $("cookExprInput").addEventListener("keydown", (e) => {
        if (e.key === "Enter") startCookExpression();
      });
    }
    if ($("cookExprHistory")) {
      $("cookExprHistory").addEventListener("change", (e) => {
        if (e.target.value) loadCookHistoryDetail(e.target.value, "expr");
      });
    }
    if ($("viewCook")) {
      $("viewCook").addEventListener("click", (e) => {
        const chartBtn = e.target.closest("[data-disloc-chart]");
        if (chartBtn) {
          openCookDislocChart(chartBtn.dataset.dislocChart);
          return;
        }
        const closeChart = e.target.closest("[data-close-disloc-chart]");
        if (closeChart) {
          state.cookDislocChartPair = null;
          if ($("cookDislocChartBox")) $("cookDislocChartBox").classList.add("hidden");
          return;
        }
        const diagBtn = e.target.closest("[data-cook-diag]");
        if (diagBtn) {
          startCookDiagnosis([diagBtn.dataset.cookDiag], diagBtn.dataset.cookDiagLabel || "");
          return;
        }
        const closeSpot = e.target.closest("[data-close-spotlight]");
        if (closeSpot) {
          if ($("cookDiagSpotlight")) $("cookDiagSpotlight").classList.add("hidden");
          if ($("cookMapSpotlight")) $("cookMapSpotlight").classList.add("hidden");
          return;
        }
        const bbBtn = e.target.closest("[data-cook-to-bb]");
        if (bbBtn) {
          openBbModalWithTopic(bbBtn.dataset.cookToBb);
          return;
        }
        const exBtn = e.target.closest("[data-cook-to-expr]");
        if (exBtn) {
          $("cookExprInput").value = exBtn.dataset.cookToExpr;
          switchCookSubTab("expr");
          $("cookExprInput").focus();
          return;
        }
        const evChip = e.target.closest("[data-cook-event-chip]");
        if (evChip) {
          $("cookEventInput").value = evChip.dataset.cookEventChip;
          $("cookEventInput").focus();
        }
      });
    }
  }

  // =========================================================================
  // 전략 쿠킹 데스크 (Strategy Cooking Desk)
  // =========================================================================
  function openBbModalWithTopic(topic) {
    openBbModal();
    if ($("bbCustomTopic") && topic) {
      $("bbCustomTopic").value = topic;
    }
  }

  function switchCookSubTab(tab) {
    state.cookTab = tab;
    document.querySelectorAll(".cook-subtab").forEach((b) => {
      b.classList.toggle("active", b.dataset.cookTab === tab);
    });
    if ($("cookPaneMorning")) $("cookPaneMorning").classList.toggle("hidden", tab !== "morning");
    if ($("cookPaneRadar")) $("cookPaneRadar").classList.toggle("hidden", tab !== "radar");
    if ($("cookPaneMap")) $("cookPaneMap").classList.toggle("hidden", tab !== "map");
    if ($("cookPaneEvent")) $("cookPaneEvent").classList.toggle("hidden", tab !== "event");
    if ($("cookPaneExpr")) $("cookPaneExpr").classList.toggle("hidden", tab !== "expr");
  }

  async function initCookDeskView() {
    loadCookMorningList();
    loadCookHistories();
    if (!state.cookScan) {
      await loadCookScan(false);
    }
  }

  async function loadCookMorningList() {
    try {
      const res = await fetch(`${BB_BRIDGE}/cook/morning`, { cache: "no-store" });
      if (!res.ok) return;
      const j = await res.json();
      const items = j.items || [];
      state.cookMorningList = items;
      const sel = $("cookMorningSelect");
      if (sel) {
        if (items.length) {
          sel.innerHTML = items
            .map((x) => `<option value="${escapeHtml(x.id)}">📅 ${escapeHtml(x.date)} (${escapeHtml((x.generated_at || "").slice(11, 16))})</option>`)
            .join("");
          sel.classList.remove("hidden");
        } else {
          sel.classList.add("hidden");
        }
      }
      if (j.latest) {
        state.cookMorningActive = j.latest;
        renderCookMorning1P(j.latest);
      } else if ($("cookMorningBody")) {
        $("cookMorningBody").innerHTML = `
          <div class="cook-empty-hint">
            아직 생성된 모닝 1P 요약이 없습니다.<br/>
            우측 상단 <strong>[☕ 지금 1P 생성]</strong>을 누르거나 매일 아침 <strong>07:50</strong> 자동 생성을 기다려 주세요.
          </div>`;
      }
    } catch {
      // ignore offline
    }
  }

  async function loadCookMorningDetail(mid) {
    try {
      const res = await fetch(`${BB_BRIDGE}/cook/morning/${encodeURIComponent(mid)}`, { cache: "no-store" });
      if (!res.ok) return;
      const doc = await res.json();
      state.cookMorningActive = doc;
      renderCookMorning1P(doc);
    } catch {
      // ignore
    }
  }

  async function startCookMorning1P() {
    const syncTg = Boolean($("cookMorningSyncTg")?.checked);
    const model = $("cookMorningModel")?.value || "gemini-4-neon-high";
    const btn = $("cookMorningRunBtn");
    const prog = $("cookMorningProgress");
    const stepEl = $("cookMorningProgressStep");
    const logsEl = $("cookMorningProgressLogs");

    if (btn) btn.disabled = true;
    if (prog) prog.classList.remove("hidden");
    if (stepEl) stepEl.textContent = syncTg ? "1/4 텔레그램 최신 동기화 + 1P 생성 시작 중..." : "모닝 1P 생성 시작 중...";
    if (logsEl) logsEl.textContent = "";

    try {
      const res = await fetch(`${BB_BRIDGE}/cook/morning/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sync_telegram: syncTg, model }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);

      if (state.cookMorningPoll) clearInterval(state.cookMorningPoll);
      state.cookMorningPoll = setInterval(async () => {
        try {
          const stRes = await fetch(`${BB_BRIDGE}/cook/status/${encodeURIComponent(json.job_id)}`, { cache: "no-store" });
          if (stRes.status === 404) {
            clearInterval(state.cookMorningPoll);
            state.cookMorningPoll = null;
            if (btn) btn.disabled = false;
            if (stepEl) stepEl.textContent = "⚠️ 브리지 서버가 재시작되어 이전 작업이 종료되었습니다. 최신 1P 목록을 다시 불러옵니다.";
            loadCookMorningList();
            return;
          }
          if (!stRes.ok) return;
          const job = await stRes.json();
          if (stepEl) stepEl.textContent = job.step || "생성 중...";
          if (logsEl) logsEl.textContent = (job.logs || []).join("\n");
          if (job.status === "done") {
            clearInterval(state.cookMorningPoll);
            state.cookMorningPoll = null;
            if (prog) prog.classList.add("hidden");
            if (btn) btn.disabled = false;
            if (job.result) {
              state.cookMorningActive = job.result;
              renderCookMorning1P(job.result);
            }
            loadCookMorningList();
            loadCookScan(false);
          } else if (job.status === "error") {
            clearInterval(state.cookMorningPoll);
            state.cookMorningPoll = null;
            if (btn) btn.disabled = false;
            if (stepEl) stepEl.textContent = `❌ 오류: ${job.error || "생성 실패"}`;
          }
        } catch {
          // ignore
        }
      }, 2200);
    } catch (err) {
      if (btn) btn.disabled = false;
      if (prog) prog.classList.add("hidden");
      alert(`모닝 1P 생성 요청 실패: ${err.message}`);
    }
  }

  function renderCookMorning1P(d) {
    const body = $("cookMorningBody");
    if (!body || !d) return;
    const pulse = d.macro_pulse || {};
    const tiles = pulse.key_tiles || [];
    const flow = d.money_flow_summary || {};
    const drivers = d.top_price_drivers || [];
    const dislocs = d.rates_fx_highlights || [];
    const tgLines = d.telegram_vs_market || [];
    const ideas = d.cooking_ideas || [];
    const watches = d.upcoming_watch || [];
    const guards = d.guardrails || [];

    if ($("cookMorningMeta")) {
      $("cookMorningMeta").textContent = `생성 ${d.generated_at || ""} · 블룸버그 ${d.bb_as_of || "-"} · ${d.telegram_sync_note || ""} · ${d.model || ""}`;
    }

    body.innerHTML = `
      <div class="m1p-banner">
        <div class="m1p-banner-top">
          <span><strong>📅 ${escapeHtml(d.date || "")} MORNING STRATEGY COOKING SHEET</strong></span>
          <span>${d.telegram_synced ? "🟢 텔레그램 최신 동기화 반영" : "📄 최신 로컬 데이터 반영"} · BB ${escapeHtml(d.bb_as_of || "-")}</span>
        </div>
        <h4>${escapeHtml(d.headline_banner || "")}</h4>
        ${pulse.regime_summary ? `<div class="m1p-pulse-text">${escapeHtml(pulse.regime_summary)}</div>` : ""}
        ${
          tiles.length
            ? `<div class="m1p-tiles">
                ${tiles
                  .map(
                    (t) => `<div class="m1p-tile"><div class="k">${escapeHtml(t.label || "")}</div><div class="v">${escapeHtml(t.value || "")}</div></div>`
                  )
                  .join("")}
               </div>`
            : ""
        }
      </div>

      <div class="m1p-flow-strip">
        <div class="m1p-flow-item"><strong>💱 10개 통화 머니플로우</strong>${escapeHtml(flow.fx_line || "-")}</div>
        <div class="m1p-flow-item"><strong>🏛️ 8개국 10Y 채권 강약</strong>${escapeHtml(flow.rates_line || "-")}</div>
        <div class="m1p-flow-item"><strong>📐 4개국 커브 국면</strong>${escapeHtml(flow.curve_line || "-")}</div>
      </div>

      <div class="cook-dual-grid">
        <div class="m1p-sec">
          <div class="m1p-sec-title">
            <span>🚨 핵심 가격 급변 &amp; 원인 판별</span>
            <button class="cook-mini-btn" onclick="document.querySelector('[data-cook-tab=radar]')?.click()">전체 보기 →</button>
          </div>
          <div class="m1p-driver-list">
            ${drivers
              .map((dv) => {
                const dtype = dv.driver_type || "flow_unexplained";
                const bias = dv.action_bias || "";
                const bCls = bias.includes("추격") ? "cook-badge-clash" : bias.includes("되돌림") ? "cook-badge-align" : "cook-badge-neutral";
                return `
                  <div class="m1p-driver-row">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin-bottom:4px;">
                      <span><strong>${escapeHtml(dv.label || "")}</strong> <span class="signal-sub">${escapeHtml(dv.move_str || "")}</span></span>
                      <span>
                        <span class="cook-badge cook-driver-${escapeHtml(dtype)}">${escapeHtml(dv.driver_label || "")}</span>
                        <span class="cook-badge ${bCls}">${escapeHtml(bias)}</span>
                      </span>
                    </div>
                    <div style="color:var(--text-muted);">${escapeHtml(dv.why || "")}</div>
                  </div>`;
              })
              .join("")}
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:12px;">
          <div class="m1p-sec">
            <div class="m1p-sec-title">
              <span>🔗 금리차 vs 환율 핵심 괴리</span>
              <button class="cook-mini-btn" onclick="document.querySelector('[data-cook-tab=map]')?.click()">17페어 보기 →</button>
            </div>
            <div class="m1p-driver-list">
              ${dislocs
                .map(
                  (dl) => `
                <div class="m1p-driver-row">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                    <strong>${escapeHtml(dl.pair || "")} ↔ ${escapeHtml(dl.spread_label || "")}</strong>
                    <span class="signal-sub">Z=${Number(dl.z || 0) >= 0 ? "+" : ""}${dl.z} · R² ${dl.r2}%</span>
                  </div>
                  <div style="color:var(--text-muted);margin-top:2px;">${escapeHtml(dl.takeaway || "")}</div>
                </div>`
                )
                .join("")}
            </div>
          </div>

          <div class="m1p-sec">
            <div class="m1p-sec-title"><span>💬 최신 텔레그램 핵심 &amp; 시장 온도차</span></div>
            <ul class="m1p-list">
              ${tgLines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}
            </ul>
          </div>
        </div>
      </div>

      <div class="m1p-sec">
        <div class="m1p-sec-title"><span>🎯 오늘 고민해볼 전략 아이디어 (Pre-Trade Cooking)</span></div>
        <div class="m1p-ideas-grid">
          ${ideas
            .map((id) => {
              const prompt = `${id.title} (${id.instrument}) — ${id.thesis}`;
              return `
                <div class="m1p-idea-card">
                  <h5>#${id.rank || ""} ${escapeHtml(id.title || "")}</h5>
                  <span class="m1p-idea-inst">${escapeHtml(id.instrument || "")}</span>
                  <div>${escapeHtml(id.thesis || "")}</div>
                  <div style="font-size:11.8px;color:var(--text-muted);"><strong>체크:</strong> ${escapeHtml(id.edge_check || "")}</div>
                  <div style="font-size:11.8px;color:var(--rose);"><strong>틀렸다는 신호:</strong> ${escapeHtml(id.invalidation || "")}</div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:auto;padding-top:6px;">
                    <button class="cook-mini-btn" data-cook-to-expr="${escapeHtml(prompt)}">🧪 상품 모양 비교</button>
                    <button class="cook-mini-btn" data-cook-to-bb="${escapeHtml(prompt)}">🔬 BB 심층 리서치</button>
                  </div>
                </div>`;
            })
            .join("")}
        </div>
      </div>

      <div class="cook-dual-grid">
        <div class="m1p-sec">
          <div class="m1p-sec-title"><span>📅 오늘~이번 주 꼭 챙길 일정 · 촉매</span></div>
          <ul class="m1p-list">
            ${watches.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}
          </ul>
        </div>
        <div class="cook-warn-box" style="margin-top:0;">
          <h4>⚠️ 오늘 특히 조심할 함정 (가드레일)</h4>
          <ul>
            ${guards.map((g) => `<li>${escapeHtml(g)}</li>`).join("")}
          </ul>
        </div>
      </div>
    `;
  }

  function fmtCookVal(val, unit) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "-";
    const n = Number(val);
    if (unit === "raw_bp") return `${n >= 0 ? "+" : ""}${n.toFixed(1)}bp`;
    if (unit === "bp") return `${n.toFixed(3)}%`;
    if (unit === "pt") return n.toFixed(2);
    return n >= 100 ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : n.toFixed(4);
  }

  function fmtCookChg(val, unit) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "-";
    const n = Number(val);
    const cls = n > 0 ? "cook-chg-up" : n < 0 ? "cook-chg-dn" : "";
    const suf = unit === "bp" || unit === "raw_bp" ? "bp" : unit === "pt" ? "pt" : "%";
    const dec = unit === "bp" || unit === "raw_bp" ? 1 : 2;
    return `<span class="${cls}">${n >= 0 ? "+" : ""}${n.toFixed(dec)}${suf}</span>`;
  }

  async function loadCookScan(force = false) {
    const statusEl = $("cookScanStatus");
    const badgeEl = $("cookRegimeBadge");
    const refreshBtn = $("cookRefreshBtn");
    if (refreshBtn) {
      refreshBtn.disabled = true;
      refreshBtn.textContent = "⏳ 스캔 중...";
    }
    if (statusEl) {
      statusEl.classList.add("hidden");
    }
    try {
      const url = force ? `${BB_BRIDGE}/cook/scan?force=1` : `${BB_BRIDGE}/cook/scan`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      const data = await res.json();
      state.cookScan = data;
      renderCookScan(data);
    } catch (err) {
      if (badgeEl) {
        badgeEl.textContent = "🔴 로컬 BB 브리지 연결 필요";
        badgeEl.className = "bb-status-pill offline";
      }
      if (statusEl) {
        statusEl.textContent = `⚠️ 실시간 스캔 실패: ${err.message} (로컬 127.0.0.1:8765 서버 및 블룸버그 터미널 로그인 상태를 확인해 주세요)`;
        statusEl.classList.remove("hidden");
      }
    } finally {
      if (refreshBtn) {
        refreshBtn.disabled = false;
        refreshBtn.textContent = "🔄 실시간 스캔";
      }
    }
  }

  function renderCookScan(data) {
    const reg = data.fitd_regime || {};
    const badgeEl = $("cookRegimeBadge");
    if (badgeEl) {
      const code = reg.regime_code || "NORMAL";
      const stress = reg.fx_stress_score != null ? ` · FX Stress ${reg.fx_stress_score}` : "";
      const sofr = data.sofr_1y_implied_bp != null ? ` · SOFR 1Y ${data.sofr_1y_implied_bp >= 0 ? "+" : ""}${data.sofr_1y_implied_bp}bp` : "";
      badgeEl.textContent = `🟢 ${code}${stress}${sofr} (BB ${data.bb_as_of || "-"})`;
      badgeEl.className = "bb-status-pill online";
    }

    if ($("cookMatrixMeta")) {
      const aiTag = data.ai_pricing_updated_at ? ` · ✨ AI 가격번역 ${data.ai_pricing_updated_at}` : " · 기본 정량 번역 (우측 상단 [AI 가격가정 번역]으로 업그레이드 가능)";
      $("cookMatrixMeta").textContent = `블룸버그 ${data.bb_as_of || "-"} · 스캔 ${data.generated_at || ""}${aiTag}`;
    }

    // 1) 순수 가격 급변 모니터 & 원인 판별 보드
    if ($("cookMoverMeta") && data.driver_cache_updated_at) {
      $("cookMoverMeta").textContent = `금리 13 · 커브 4 · FX 45페어 · 스프레드 30 전체 가격 급변 모니터링 · 마지막 AI 뉴스·원인 진단: ${data.driver_cache_updated_at}`;
    }
    renderCookMovers();

    // 2) Aux macro dashboard + Matrix table + FX45 + Country spreads + Strength Map + Rates-FX Dislocation
    renderCookAux();
    renderCookMatrix();
    renderCookFx45();
    renderCookSpreads();
    renderCookStrengthMap();
    renderCookDislocation();

    // 3) Event chips
    const evChipsEl = $("cookEventChips");
    if (evChipsEl && !evChipsEl.dataset.populated) {
      const evs = data.suggested_events || [];
      evChipsEl.innerHTML = evs
        .map(
          (ev) =>
            `<button class="qa-chip" data-cook-event-chip="${escapeHtml(ev.title)}">${escapeHtml(ev.tag ? `[${ev.tag}] ` : "")}${escapeHtml(ev.title)}</button>`
        )
        .join("");
      evChipsEl.dataset.populated = "1";
    }
  }

  function renderDriverDiagHtml(diag) {
    if (!diag) return "";
    const dtype = diag.driver_type || "flow_unexplained";
    const bias = diag.action_bias || "";
    const biasCls = bias.includes("추격") ? "cook-badge-clash" : bias.includes("되돌림") ? "cook-badge-align" : "cook-badge-neutral";
    return `
      <div class="cook-diag-box">
        <div class="cook-diag-head">
          <span class="cook-badge cook-driver-${escapeHtml(dtype)}">${escapeHtml(diag.driver_label || dtype)}</span>
          <span class="cook-badge ${biasCls}">👉 ${escapeHtml(bias)}</span>
        </div>
        <div style="font-weight:700;color:var(--text);">${escapeHtml(diag.headline || "")}</div>
        <div style="color:var(--text-muted);">${escapeHtml(diag.evidence || "")}</div>
        ${diag.fundamental_verdict ? `<div><strong>판별:</strong> ${escapeHtml(diag.fundamental_verdict)}</div>` : ""}
        ${diag.action_note ? `<div style="color:var(--primary);"><strong>💡 힌트:</strong> ${escapeHtml(diag.action_note)}</div>` : ""}
        <div style="font-size:10.5px;color:var(--text-dim);">진단 시점: ${escapeHtml(diag.diagnosed_at || "")} (${escapeHtml(diag.model || "")})</div>
      </div>`;
  }

  function renderCookMovers() {
    const grid = $("cookMoversGrid");
    if (!grid || !state.cookScan) return;
    const cat = state.cookMoverCat || "all_top";
    const pm = state.cookScan.price_movers || {};
    const list = pm[cat] || [];

    if (!list.length) {
      grid.innerHTML = `<div class="signal-sub" style="padding:14px;">표시할 가격 급변 항목이 없습니다.</div>`;
      return;
    }

    grid.innerHTML = list
      .map((m) => {
        const diag = m.driver_diag;
        const cardTypeCls = diag ? `type-${diag.driver_type || "flow_unexplained"}` : "";
        const s5 = m.shock_5d_sigma;
        const shockStr = s5 != null ? `5일 ${s5 >= 0 ? "+" : ""}${Number(s5).toFixed(1)}σ` : "";
        const z = Number(m.z_20d ?? 0);
        const pct = Number(m.pct_1y ?? 50);
        const idioPct = m.idio_share_pct != null ? Number(m.idio_share_pct) : null;
        const cookPrompt = `${m.label} (5일 ${m.chg_5d ?? "-"}, 20일 Z=${z >= 0 ? "+" : ""}${z.toFixed(2)}, ${m.factor_tag}${diag ? " · " + diag.headline : ""}) — 어떤 포지션 모양이 유리한지 비교`;

        return `
          <div class="cook-mover-card ${escapeHtml(cardTypeCls)}">
            <div class="cook-hit-top">
              <span class="cook-hit-title">
                ${escapeHtml(m.label)}
                ${shockStr ? `<span class="cook-badge ${Math.abs(s5) >= 1.8 ? "cook-badge-clash" : "cook-badge-silent"}">${escapeHtml(shockStr)}</span>` : ""}
              </span>
              <span class="cook-hit-metrics">
                <strong>${fmtCookVal(m.latest, m.unit)}</strong> · 1일 ${fmtCookChg(m.chg_1d, m.unit)} · 5일 ${fmtCookChg(m.chg_5d, m.unit)} · Z=${z >= 0 ? "+" : ""}${z.toFixed(2)} · 1년 ${pct.toFixed(0)}%
              </span>
            </div>

            <div class="cook-factor-strip">
              <span><strong>${escapeHtml(m.factor_tag || "⚖️ 요인 분해")}</strong>${m.factor_summary ? ` · ${escapeHtml(m.factor_summary)}` : ""}</span>
              ${
                idioPct != null
                  ? `<span style="font-size:11px;color:var(--text-muted);white-space:nowrap;">고유 ${idioPct.toFixed(0)}%<span class="cook-idio-bar"><span class="cook-idio-fill" style="width:${Math.max(4, Math.min(100, idioPct))}%"></span></span></span>`
                  : ""
              }
            </div>

            ${diag ? renderDriverDiagHtml(diag) : ""}

            <div class="cook-hit-actions">
              <button class="cook-mini-btn" data-cook-diag="${escapeHtml(m.id)}" data-cook-diag-label="${escapeHtml(m.label)}">
                ${diag ? "↻ 원인 재진단" : "🔍 왜 움직였지? (뉴스·펀더멘털 판별)"}
              </button>
              <button class="cook-mini-btn" data-cook-to-expr="${escapeHtml(cookPrompt)}">🧪 상품 후보 비교</button>
              <button class="cook-mini-btn" data-cook-to-bb="${escapeHtml(cookPrompt)}">🔬 BB 심층 리서치</button>
            </div>
          </div>`;
      })
      .join("");
  }

  async function startCookDiagnosis(targetIds = [], labelHint = "") {
    const model = $("cookDiagModel")?.value || "gemini-3.8-flash-high";
    const prog = $("cookDiagProgress");
    const stepEl = $("cookDiagProgressStep");
    const logsEl = $("cookDiagProgressLogs");
    const batchBtn = $("cookBatchDiagBtn");

    if (batchBtn) batchBtn.disabled = true;
    if (prog) {
      prog.classList.remove("hidden");
      prog.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    if (stepEl) {
      stepEl.textContent = targetIds.length
        ? `🔍 ${labelHint || targetIds[0]} — 실시간 뉴스 검색 & 펀더멘털·수급 원인 판별 중...`
        : "🔍 오늘의 가격 급변 Top 8 — 실시간 뉴스 검색 & 원인 일괄 진단 중...";
    }
    if (logsEl) logsEl.textContent = "";

    try {
      const res = await fetch(`${BB_BRIDGE}/cook/diagnose`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target_ids: targetIds, model }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);

      if (state.cookDiagPoll) clearInterval(state.cookDiagPoll);
      state.cookDiagPoll = setInterval(async () => {
        try {
          const stRes = await fetch(`${BB_BRIDGE}/cook/status/${encodeURIComponent(json.job_id)}`, { cache: "no-store" });
          if (stRes.status === 404) {
            clearInterval(state.cookDiagPoll);
            state.cookDiagPoll = null;
            if (batchBtn) batchBtn.disabled = false;
            if (stepEl) stepEl.textContent = "⚠️ 브리지 서버가 재시작되어 이전 진단 작업이 중단되었습니다. 다시 실행해 주세요.";
            return;
          }
          if (!stRes.ok) return;
          const job = await stRes.json();
          if (stepEl) stepEl.textContent = job.step || "진단 중...";
          if (logsEl) logsEl.textContent = (job.logs || []).join("\n");

          if (job.status === "done") {
            clearInterval(state.cookDiagPoll);
            state.cookDiagPoll = null;
            if (prog) prog.classList.add("hidden");
            if (batchBtn) batchBtn.disabled = false;

            await loadCookScan(false);

            if (targetIds.length === 1 && job.result?.diagnoses) {
              const tid = targetIds[0];
              const dObj = job.result.diagnoses[tid] || Object.values(job.result.diagnoses)[0];
              const spot = state.cookTab === "map" ? $("cookMapSpotlight") : $("cookDiagSpotlight");
              if (spot && dObj) {
                spot.innerHTML = `
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;">
                    <strong style="font-size:14.5px;">🔍 개별 원인 진단 결과 — ${escapeHtml(labelHint || tid)}</strong>
                    <button class="cook-mini-btn" data-close-spotlight="1">닫기 ✕</button>
                  </div>
                  ${renderDriverDiagHtml(dObj)}
                `;
                spot.classList.remove("hidden");
                spot.scrollIntoView({ behavior: "smooth", block: "nearest" });
              }
            }
          } else if (job.status === "error") {
            clearInterval(state.cookDiagPoll);
            state.cookDiagPoll = null;
            if (batchBtn) batchBtn.disabled = false;
            if (stepEl) stepEl.textContent = `❌ 진단 오류: ${job.error || "실패"}`;
          }
        } catch {
          // ignore transient poll error
        }
      }, 1800);
    } catch (err) {
      if (batchBtn) batchBtn.disabled = false;
      if (prog) prog.classList.add("hidden");
      alert(`원인 진단 요청 실패: ${err.message}`);
    }
  }

  function renderCookMatrix() {
    const tbody = $("cookMatrixBody");
    if (!tbody || !state.cookScan) return;
    const grp = state.cookGroup || "ALL";
    const rows = (state.cookScan.matrix_rows || []).filter((r) => {
      if (grp === "ALL") return true;
      if (grp === "Cross") return r.group === "Cross" || r.group === "Vol";
      return r.group === grp;
    });

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="signal-sub" style="text-align:center;padding:18px;">해당 분류의 자산이 없습니다.</td></tr>`;
      return;
    }

    tbody.innerHTML = rows
      .map((r) => {
        const pct = Number(r.pct_1y ?? 50);
        const fillCls = pct >= 80 ? "high" : pct <= 20 ? "low" : "";
        const diag = r.driver_diag;
        const diagCell = diag
          ? `<span class="cook-badge cook-driver-${escapeHtml(diag.driver_type || "flow_unexplained")}" title="${escapeHtml(diag.headline || "")}">${escapeHtml(diag.driver_label || "")}</span>
             <div style="margin-top:4px;"><button class="cook-mini-btn" data-cook-diag="${escapeHtml(r.id)}" data-cook-diag-label="${escapeHtml(r.label)}">↻ 재진단</button></div>`
          : `<button class="cook-mini-btn" data-cook-diag="${escapeHtml(r.id)}" data-cook-diag-label="${escapeHtml(r.label)}">🔍 원인</button>`;

        return `
          <tr>
            <td><strong>${escapeHtml(r.label)}</strong><div style="font-size:11px;color:var(--text-dim);">${escapeHtml(r.sub_tag || r.group)}</div></td>
            <td class="num"><strong>${fmtCookVal(r.latest, r.unit)}</strong></td>
            <td class="num">${fmtCookChg(r.chg_5d, r.unit)}<div style="font-size:11px;">${fmtCookChg(r.chg_20d, r.unit)}</div></td>
            <td class="num"><span class="cook-pct-bar"><span class="cook-pct-fill ${fillCls}" style="width:${Math.max(4, Math.min(100, pct))}%"></span></span>${pct.toFixed(0)}%</td>
            <td style="min-width:145px;">
              <div style="font-size:12px;font-weight:600;">${escapeHtml(r.factor_tag || "—")}</div>
              <div style="font-size:11px;color:var(--text-dim);">${r.idio_share_pct != null ? `고유 ${Number(r.idio_share_pct).toFixed(0)}% · R² ${r.r2_global_60d ?? "-"}%` : "기준 팩터"}</div>
            </td>
            <td style="font-size:12px;">${escapeHtml(r.fitd_label || "—")}</td>
            <td class="cook-priced-in">${escapeHtml(r.priced_in_note || "")}</td>
            <td style="white-space:nowrap;">${diagCell}</td>
          </tr>`;
      })
      .join("");
  }

  function renderCookAux() {
    const el = $("cookAuxGrid");
    if (!el || !state.cookScan) return;
    const aux = state.cookScan.aux_indicators || [];
    const groups = [
      { key: "rates_decomp", title: "🇺🇸 금리 분해 & 기대인플레" },
      { key: "policy_liq", title: "🏦 정책경로 & 스왑" },
      { key: "vol_credit", title: "⚡ 변동성 & 크레딧 OAS" },
      { key: "cross", title: "🛢️ 원자재 & 크로스" },
    ];
    el.innerHTML = groups
      .map((g) => {
        const items = aux.filter((x) => x.cat === g.key);
        return `
          <div class="cook-aux-group">
            <h4>${g.title}</h4>
            ${items
              .map(
                (a) => `
              <div class="cook-aux-row">
                <span class="cook-aux-lbl">${escapeHtml(a.label)}</span>
                <span class="cook-aux-val">
                  ${fmtCookVal(a.latest, a.unit)}
                  ${a.chg_5d != null ? `<span class="cook-aux-sub">${fmtCookChg(a.chg_5d, a.unit)}</span>` : ""}
                </span>
              </div>`
              )
              .join("")}
          </div>`;
      })
      .join("");
  }

  function renderCookFx45() {
    const tbody = $("cookFxBody");
    if (!tbody || !state.cookScan) return;
    const flt = state.cookFxFilter || "HOT";
    const srt = state.cookFxSort || "z";
    let list = (state.cookScan.fx_45_pairs || []).slice();

    if (flt === "HOT") {
      list = list.filter((p) => Math.abs(Number(p.z_20d || 0)) >= 1.3 || Number(p.pct_1y || 50) >= 90 || Number(p.pct_1y || 50) <= 10);
      if (!list.length) list = (state.cookScan.fx_45_pairs || []).slice(0, 12);
    } else if (flt !== "ALL") {
      list = list.filter((p) => p.base === flt || p.quote === flt);
    }

    list.sort((a, b) => {
      if (srt === "chg5") return Math.abs(Number(b.chg_5d || 0)) - Math.abs(Number(a.chg_5d || 0));
      if (srt === "carry") return Math.abs(Number(b.carry_pct ?? -99)) - Math.abs(Number(a.carry_pct ?? -99));
      if (srt === "low_dxy") return Math.abs(Number(a.corr_dxy_60d ?? 1)) - Math.abs(Number(b.corr_dxy_60d ?? 1));
      if (srt === "extreme") return Math.abs(Number(b.pct_1y || 50) - 50) - Math.abs(Number(a.pct_1y || 50) - 50);
      return Math.abs(Number(b.z_20d || 0)) - Math.abs(Number(a.z_20d || 0));
    });

    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="signal-sub" style="text-align:center;padding:16px;">조건에 맞는 페어가 없습니다.</td></tr>`;
      return;
    }

    tbody.innerHTML = list
      .map((p) => {
        const pct = Number(p.pct_1y ?? 50);
        const fillCls = pct >= 85 ? "high" : pct <= 15 ? "low" : "";
        const z = Number(p.z_20d ?? 0);
        const zCls = z >= 1.3 ? "cook-chg-up" : z <= -1.3 ? "cook-chg-dn" : "";
        const carryStr = p.carry_pct != null ? `${p.carry_pct >= 0 ? "+" : ""}${p.carry_pct.toFixed(2)}%` : "—";
        const prompt = `${p.pair} (20일 Z=${z >= 0 ? "+" : ""}${z.toFixed(2)}, 1년 ${pct.toFixed(0)}%, 캐리 ${carryStr}) — 이 통화쌍 방향성과 대체 포지션 후보 비교`;
        return `
          <tr>
            <td><strong>${escapeHtml(p.pair)}</strong>${p.e3_note ? `<div style="font-size:10.5px;color:var(--primary);">${escapeHtml(p.e3_note)}</div>` : ""}</td>
            <td class="num"><strong>${fmtCookVal(p.latest, "%")}</strong></td>
            <td class="num">${fmtCookChg(p.chg_5d, "%")}<div style="font-size:11px;">${fmtCookChg(p.chg_20d, "%")}</div></td>
            <td class="num"><span class="${zCls}">${z >= 0 ? "+" : ""}${z.toFixed(2)}</span></td>
            <td class="num"><span class="cook-pct-bar"><span class="cook-pct-fill ${fillCls}" style="width:${Math.max(4, Math.min(100, pct))}%"></span></span>${pct.toFixed(0)}%</td>
            <td class="num">${carryStr}</td>
            <td class="num" style="font-size:11.5px;color:var(--text-muted);">DXY <strong>${p.corr_dxy_60d ?? "-"}</strong> · US10 <strong>${p.corr_ust10_60d ?? "-"}</strong></td>
            <td style="white-space:nowrap;">
              <button class="cook-mini-btn" title="왜 움직였지? 원인 진단" data-cook-diag="${escapeHtml(p.id)}" data-cook-diag-label="${escapeHtml(p.pair)}">🔍</button>
              <button class="cook-mini-btn" title="상품 후보 비교" data-cook-to-expr="${escapeHtml(prompt)}">🧪</button>
              <button class="cook-mini-btn" title="BB 심층 리서치" data-cook-to-bb="${escapeHtml(prompt)}">🔬</button>
            </td>
          </tr>`;
      })
      .join("");
  }

  function renderCookSpreads() {
    const tbody = $("cookSpreadBody");
    if (!tbody || !state.cookScan) return;
    const flt = state.cookSpFilter || "HOT";
    const srt = state.cookSpSort || "z";
    let list = (state.cookScan.country_spreads || []).slice();

    if (flt === "HOT") {
      list = list.filter((s) => Math.abs(Number(s.z_20d || 0)) >= 1.0 || Number(s.pct_1y || 50) >= 88 || Number(s.pct_1y || 50) <= 12);
      if (!list.length) list = (state.cookScan.country_spreads || []).slice(0, 10);
    } else if (flt !== "ALL") {
      list = list.filter((s) => s.c1 === flt || s.c2 === flt);
    }

    list.sort((a, b) => {
      if (srt === "extreme") return Math.abs(Number(b.pct_1y || 50) - 50) - Math.abs(Number(a.pct_1y || 50) - 50);
      if (srt === "chg5") return Math.abs(Number(b.chg_5d || 0)) - Math.abs(Number(a.chg_5d || 0));
      if (srt === "low_dxy") return Math.abs(Number(a.corr_dxy_60d ?? 1)) - Math.abs(Number(b.corr_dxy_60d ?? 1));
      return Math.abs(Number(b.z_20d || 0)) - Math.abs(Number(a.z_20d || 0));
    });

    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="signal-sub" style="text-align:center;padding:16px;">조건에 맞는 스프레드가 없습니다.</td></tr>`;
      return;
    }

    tbody.innerHTML = list
      .map((s) => {
        const pct = Number(s.pct_1y ?? 50);
        const fillCls = pct >= 85 ? "high" : pct <= 15 ? "low" : "";
        const z = Number(s.z_20d ?? 0);
        const zCls = z >= 1.3 ? "cook-chg-up" : z <= -1.3 ? "cook-chg-dn" : "";
        const prompt = `${s.label} 국가간 금리 스프레드 (현재 ${s.latest >= 0 ? "+" : ""}${Number(s.latest).toFixed(1)}bp, 20일 Z=${z >= 0 ? "+" : ""}${z.toFixed(2)}, 1년 ${pct.toFixed(0)}%) — 상대가치 전략 및 대체 포지션 비교`;
        return `
          <tr>
            <td><strong>${escapeHtml(s.label)}</strong></td>
            <td><span class="cook-badge cook-badge-neutral">${escapeHtml(s.tenor)}</span></td>
            <td class="num"><strong>${fmtCookVal(s.latest, "raw_bp")}</strong></td>
            <td class="num">${fmtCookChg(s.chg_5d, "raw_bp")}<div style="font-size:11px;">${fmtCookChg(s.chg_20d, "raw_bp")}</div></td>
            <td class="num"><span class="${zCls}">${z >= 0 ? "+" : ""}${z.toFixed(2)}</span></td>
            <td class="num"><span class="cook-pct-bar"><span class="cook-pct-fill ${fillCls}" style="width:${Math.max(4, Math.min(100, pct))}%"></span></span>${pct.toFixed(0)}%</td>
            <td class="num" style="font-size:11.5px;color:var(--text-muted);">DXY <strong>${s.corr_dxy_60d ?? "-"}</strong> · US10 <strong>${s.corr_ust10_60d ?? "-"}</strong></td>
            <td style="white-space:nowrap;">
              <button class="cook-mini-btn" title="왜 움직였지? 원인 진단" data-cook-diag="${escapeHtml(s.id)}" data-cook-diag-label="${escapeHtml(s.label)}">🔍</button>
              <button class="cook-mini-btn" title="상품 후보 비교" data-cook-to-expr="${escapeHtml(prompt)}">🧪</button>
              <button class="cook-mini-btn" title="BB 심층 리서치" data-cook-to-bb="${escapeHtml(prompt)}">🔬</button>
            </td>
          </tr>`;
      })
      .join("");
  }

  function renderCookStrengthMap() {
    if (!state.cookScan || !state.cookScan.strength_map) return;
    const sm = state.cookScan.strength_map;
    const period = state.cookStrPeriod || "5D";

    // 1) 10개 통화 강약 가로 막대
    const fxEl = $("cookFxStrengthBars");
    const fxList = (sm.fx_strength && sm.fx_strength[period]) || [];
    if (fxEl) {
      const maxAbs = Math.max(0.5, ...fxList.map((x) => Math.abs(Number(x.score_pct || 0))));
      fxEl.innerHTML = fxList
        .map((x) => {
          const v = Number(x.score_pct || 0);
          const wPct = Math.min(48, (Math.abs(v) / maxAbs) * 48);
          const pos = v >= 0;
          const valCls = pos ? "style='color:var(--green)'" : "style='color:var(--rose)'";
          return `
            <div class="cook-bar-row">
              <div class="cook-bar-label">
                <span class="cook-bar-rank">${x.rank}</span>
                <span>${escapeHtml(x.ccy)}</span>
                <span style="font-size:10.5px;color:var(--text-dim);font-weight:500;">${escapeHtml(x.name)}</span>
              </div>
              <div class="cook-bar-track">
                <span class="cook-bar-mid"></span>
                <span class="cook-bar-fill ${pos ? "pos" : "neg"}" style="width:${wPct.toFixed(1)}%;"></span>
              </div>
              <div class="cook-bar-val" ${valCls}>${v >= 0 ? "+" : ""}${v.toFixed(2)}%</div>
            </div>`;
        })
        .join("");
    }

    // 최강 vs 최약 추천 페어 스트립
    const comboEl = $("cookTopBottomStrip");
    const combos = sm.top_bottom_combos || [];
    if (comboEl) {
      comboEl.innerHTML = combos.length
        ? `<div style="font-size:11.8px;font-weight:700;color:var(--text-muted);">🏆 최근 5일 최강 vs 최약 조합 (클릭해 바로 비교)</div>
           <div class="cook-combo-chips">
             ${combos
               .map(
                 (c) =>
                   `<button class="cook-mini-btn" data-cook-to-expr="${escapeHtml(c.direction_hint)} (5일 강약 격차 ${c.gap_5d_pct}%p) — 최적 상품 모양 비교">
                     <strong>${escapeHtml(c.pair)}</strong> (${escapeHtml(c.strong)}↑ vs ${escapeHtml(c.weak)}↓ · ${c.gap_5d_pct}%p)
                   </button>`
               )
               .join("")}
           </div>`
        : "";
    }

    // 2) 8개국 10Y 금리 강약 (금리 하락 = 채권 강세, 오른쪽 파란 막대 / 금리 상승 = 채권 약세, 왼쪽 빨간 막대)
    const rtEl = $("cookRatesStrengthBars");
    const rtList = (sm.rates_strength && sm.rates_strength[period]) || [];
    if (rtEl) {
      const maxBp = Math.max(5.0, ...rtList.map((x) => Math.abs(Number(x.chg_bp || 0))));
      rtEl.innerHTML = rtList
        .map((x) => {
          const bp = Number(x.chg_bp || 0);
          const isRally = bp <= 0;
          const wPct = Math.min(48, (Math.abs(bp) / maxBp) * 48);
          const valCls = isRally ? "style='color:var(--primary)'" : "style='color:var(--rose)'";
          return `
            <div class="cook-bar-row">
              <div class="cook-bar-label">
                <span>${escapeHtml(x.country)}</span>
                <span style="font-size:10.5px;color:var(--text-dim);font-weight:500;">${Number(x.latest).toFixed(2)}%</span>
              </div>
              <div class="cook-bar-track">
                <span class="cook-bar-mid"></span>
                <span class="cook-bar-fill ${isRally ? "rally" : "neg"}" style="width:${wPct.toFixed(1)}%;"></span>
              </div>
              <div class="cook-bar-val" ${valCls}>${bp >= 0 ? "+" : ""}${bp.toFixed(1)}bp</div>
            </div>`;
        })
        .join("");
    }

    // 3) 4개국 커브 국면 지도 (1D 선택 시 5D 커브 표시)
    const cvPeriod = period === "20D" ? "20D" : "5D";
    if ($("cookCurvePeriodHint")) $("cookCurvePeriodHint").textContent = `(${cvPeriod} 기준)`;
    const cvEl = $("cookCurveMapGrid");
    const cvList = (sm.curve_regimes && sm.curve_regimes[cvPeriod]) || [];
    if (cvEl) {
      cvEl.innerHTML = cvList
        .map(
          (c) => `
          <div class="cook-curve-tile ${escapeHtml(c.regime_code)}">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <strong>${escapeHtml(c.label)}</strong>
              <span style="font-variant-numeric:tabular-nums;font-weight:700;">${c.curr_slope_bp >= 0 ? "+" : ""}${c.curr_slope_bp.toFixed(1)}bp</span>
            </div>
            <div style="font-size:11.5px;color:var(--primary);font-weight:600;margin:3px 0;">${escapeHtml(c.regime_kr)}</div>
            <div style="font-size:11px;color:var(--text-muted);font-variant-numeric:tabular-nums;">
              단기 ${c.d_short_bp >= 0 ? "+" : ""}${c.d_short_bp}bp · 장기 ${c.d_long_bp >= 0 ? "+" : ""}${c.d_long_bp}bp · 기울기 <strong>${c.d_slope_bp >= 0 ? "+" : ""}${c.d_slope_bp}bp</strong>
            </div>
          </div>`
        )
        .join("");
    }
  }

  function renderCookDislocation() {
    const tbody = $("cookDislocBody");
    if (!tbody || !state.cookScan) return;
    const win = state.cookDislocWin || "90D";
    const ten = state.cookDislocTenor || "10Y";
    const flt = state.cookDislocFilter || "ALERT";
    const key = `${win}_${ten}`;
    const mat = state.cookScan.rates_fx_matrix || {};
    const baseList = mat[key] || state.cookScan.rates_fx_dislocation || [];
    let list = baseList.slice();

    if (flt === "TRUE_ONLY") {
      list = list.filter((d) => d.verdict_code === "true_disloc" || d.verdict_code === "multi_disloc");
    } else if (flt === "ALERT") {
      list = list.filter((d) => d.verdict_code !== "aligned");
      if (!list.length) list = baseList.slice(0, 8);
    } else if (flt === "HIGH_R2") {
      list = list.filter((d) => Number(d.adj_r2_multi ?? d.r2_90d ?? 0) >= 60);
    }

    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="signal-sub" style="text-align:center;padding:18px;">조건에 맞는 페어가 없습니다. (필터를 [전체 16]으로 바꿔 보세요)</td></tr>`;
      return;
    }

    tbody.innerHTML = list
      .map((d) => {
        const zr = Number(d.resid_z ?? 0);
        const zm = Number(d.resid_z_multi ?? zr);
        const wPct = Math.min(48, (Math.abs(zm) / 3.0) * 48);
        const zStyle =
          zm >= 0
            ? `left:50%;width:${wPct.toFixed(1)}%;background:var(--rose);`
            : `right:50%;width:${wPct.toFixed(1)}%;background:var(--green);`;
        const zrCls = zr >= 1.3 ? "cook-chg-up" : zr <= -1.3 ? "cook-chg-dn" : "";
        const zmCls = zm >= 1.3 ? "cook-chg-up" : zm <= -1.3 ? "cook-chg-dn" : "";

        let bCls = "cook-badge-neutral";
        if (d.verdict_code === "true_disloc") bCls = "cook-badge-clash";
        else if (d.verdict_code === "multi_disloc") bCls = "cook-badge-align";
        else if (d.verdict_code === "risk_justified" || d.verdict_code === "rates_disloc" || d.verdict_code === "diverged_20d") bCls = "cook-badge-silent";

        const adjR2 = Number(d.adj_r2_multi ?? 0);
        const r2R = Number(d.r2_90d ?? 0);
        const exprPrompt = `${d.pair} (${win} · ${d.spread_label}) — 순수 금리차 Z=${zr >= 0 ? "+" : ""}${zr.toFixed(2)}, 다요인(VIX·HY·WTI·구리) Z=${zm >= 0 ? "+" : ""}${zm.toFixed(2)} (${d.verdict_label}) · 어떤 포지션이 유리한지 비교`;

        return `
          <tr>
            <td style="white-space:nowrap;">
              <strong style="cursor:pointer;color:var(--primary);" data-disloc-chart="${escapeHtml(d.id)}" title="적정환율 추이 차트 열기">${escapeHtml(d.pair)} 📈</strong>
              <div style="font-size:11.2px;color:var(--text-muted);">${escapeHtml(d.spread_label)} (${d.spread_latest_bp >= 0 ? "+" : ""}${d.spread_latest_bp}bp)</div>
              <div style="font-size:10.5px;color:var(--text-dim);">20일 금리 ${fmtCookChg(d.spread_20d_chg_bp, "raw_bp")} · FX ${fmtCookChg(d.fx_20d_chg_pct, "%")}</div>
            </td>
            <td class="num">
              <strong>${fmtCookVal(d.actual_fx, "%")}</strong>
              <div style="font-size:10.5px;color:var(--text-dim);">10bp당 ${d.beta_10bp_pct >= 0 ? "+" : ""}${d.beta_10bp_pct}%</div>
            </td>
            <td class="num">
              <div>적정 <strong>${fmtCookVal(d.fair_fx, "%")}</strong> <span style="font-size:11px;color:var(--text-muted);">(${d.mispricing_pct >= 0 ? "+" : ""}${d.mispricing_pct}%)</span></div>
              <div style="font-size:11.5px;margin-top:2px;">
                Z <span class="${zrCls}"><strong>${zr >= 0 ? "+" : ""}${zr.toFixed(2)}</strong></span>
                <span style="color:var(--text-dim);margin-left:4px;">R² ${r2R.toFixed(0)}%</span>
              </div>
            </td>
            <td class="num">
              <div>적정 <strong>${fmtCookVal(d.fair_multi_fx, "%")}</strong> <span style="font-size:11px;color:var(--text-muted);">(${d.mispricing_multi_pct >= 0 ? "+" : ""}${d.mispricing_multi_pct}%)</span></div>
              <div class="cook-z-meter" style="margin-top:3px;justify-content:flex-end;">
                <span class="cook-z-track"><span class="cook-z-mid"></span><span class="cook-z-dot" style="${zStyle}"></span></span>
                <span class="${zmCls}"><strong>${zm >= 0 ? "+" : ""}${zm.toFixed(2)}</strong></span>
                <span style="font-size:11px;color:var(--text-dim);">Adj ${adjR2.toFixed(0)}%</span>
              </div>
            </td>
            <td style="min-width:225px;max-width:340px;font-size:12px;line-height:1.45;">
              <span class="cook-badge ${bCls}" style="margin-bottom:4px;">${escapeHtml(d.verdict_label || d.status)}</span>
              ${d.diverged_20d && d.verdict_code !== "diverged_20d" ? `<span class="cook-badge cook-badge-silent" style="margin-left:4px;">20일 역행</span>` : ""}
              <div>${escapeHtml(d.hint)}</div>
            </td>
            <td style="white-space:nowrap;">
              <button class="cook-mini-btn" title="적정환율 추이 차트 보기" data-disloc-chart="${escapeHtml(d.id)}">📈</button>
              <button class="cook-mini-btn" title="왜 어긋났지? 원인 진단" data-cook-diag="${escapeHtml(d.diag_id)}" data-cook-diag-label="${escapeHtml(d.pair)}">🔍</button>
              <button class="cook-mini-btn" title="상품 후보 비교" data-cook-to-expr="${escapeHtml(exprPrompt)}">🧪</button>
              <button class="cook-mini-btn" title="BB 심층 리서치" data-cook-to-bb="${escapeHtml(exprPrompt)}">🔬</button>
            </td>
          </tr>`;
      })
      .join("");
  }

  function buildLineSvg(dates, seriesList, yFmt, refLines = []) {
    const W = 520;
    const H = 175;
    const padL = 52;
    const padR = 14;
    const padT = 12;
    const padB = 24;
    const n = dates.length;
    if (n < 2) return `<div class="signal-sub">데이터 부족</div>`;

    let vals = [];
    seriesList.forEach((s) => (s.values || []).forEach((v) => { if (v != null && !Number.isNaN(Number(v))) vals.push(Number(v)); }));
    refLines.forEach((rl) => vals.push(Number(rl.val)));
    let minV = Math.min(...vals);
    let maxV = Math.max(...vals);
    if (maxV - minV < 1e-6) { minV -= 1; maxV += 1; }
    const padY = (maxV - minV) * 0.08;
    minV -= padY;
    maxV += padY;

    const xOf = (i) => padL + (i / (n - 1)) * (W - padL - padR);
    const yOf = (v) => padT + ((maxV - v) / (maxV - minV)) * (H - padT - padB);

    const yTicks = [maxV, (maxV + minV) / 2, minV].map((v) => {
      const y = yOf(v);
      return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="1" stroke-dasharray="2,3"/>
              <text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="var(--text-dim)" font-size="10">${yFmt(v)}</text>`;
    }).join("");

    const refs = refLines.map((rl) => {
      const y = yOf(rl.val);
      return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="${rl.color}" stroke-width="1" stroke-dasharray="4,3" opacity="0.8"/>`;
    }).join("");

    const paths = seriesList.map((s) => {
      const pts = s.values.map((v, i) => `${xOf(i).toFixed(1)},${yOf(Number(v)).toFixed(1)}`).join(" ");
      const lastY = yOf(Number(s.values[n - 1]));
      return `<polyline fill="none" stroke="${s.color}" stroke-width="${s.width || 1.8}" ${s.dash ? `stroke-dasharray="${s.dash}"` : ""} points="${pts}"/>
              ${s.dot ? `<circle cx="${xOf(n - 1).toFixed(1)}" cy="${lastY.toFixed(1)}" r="3.5" fill="${s.color}"/>` : ""}`;
    }).join("");

    const midIdx = Math.floor((n - 1) / 2);
    const xLabels = [0, midIdx, n - 1].map((idx) => {
      const x = xOf(idx);
      const anchor = idx === 0 ? "start" : idx === n - 1 ? "end" : "middle";
      return `<text x="${x.toFixed(1)}" y="${H - 6}" text-anchor="${anchor}" fill="var(--text-dim)" font-size="10">${escapeHtml(dates[idx].slice(2))}</text>`;
    }).join("");

    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;">${yTicks}${refs}${paths}${xLabels}</svg>`;
  }

  async function openCookDislocChart(pairId) {
    const box = $("cookDislocChartBox");
    if (!box) return;
    state.cookDislocChartPair = pairId;
    const win = state.cookDislocWin || "90D";
    const ten = state.cookDislocTenor || "10Y";
    box.classList.remove("hidden");
    box.innerHTML = `<div class="signal-sub" style="padding:12px;">📈 ${escapeHtml(pairId.toUpperCase())} (${win} · ${ten}) 적정환율 시계열을 불러오는 중...</div>`;
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });

    try {
      const res = await fetch(`${BB_BRIDGE}/cook/dislocation-chart?pair=${encodeURIComponent(pairId)}&window=${encodeURIComponent(win)}&tenor=${encodeURIComponent(ten)}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      const sr = d.series || {};
      const dates = sr.dates || [];

      const fxFmt = (v) => (v >= 100 ? v.toFixed(1) : v.toFixed(4));
      const zFmt = (v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}σ`;

      const pxSvg = buildLineSvg(
        dates,
        [
          { values: sr.fair_rates || [], color: "#f59e0b", width: 1.5, dash: "3,3" },
          { values: sr.fair_multi || [], color: "#38bdf8", width: 1.8, dash: "5,3" },
          { values: sr.actual || [], color: "var(--text)", width: 2.2, dot: true },
        ],
        fxFmt
      );

      const zSvg = buildLineSvg(
        dates,
        [
          { values: sr.z_rates || [], color: "#f59e0b", width: 1.3, dash: "3,3" },
          { values: sr.z_multi || [], color: "#38bdf8", width: 2.0, dot: true },
        ],
        zFmt,
        [
          { val: 1.5, color: "#f43f5e" },
          { val: 0, color: "var(--text-dim)" },
          { val: -1.5, color: "#10b981" },
        ]
      );

      const c20 = d.contrib_20d || {};
      const contribHtml =
        c20.actual_pct != null
          ? `
        <div class="cook-contrib-strip">
          <span style="font-weight:700;color:var(--text-muted);align-self:center;">📐 최근 20일 변동 분해:</span>
          <span class="cook-contrib-pill">실제 FX <strong>${c20.actual_pct >= 0 ? "+" : ""}${c20.actual_pct}%</strong></span>
          <span class="cook-contrib-pill">금리차(${escapeHtml(d.spread_label)}) <strong>${c20.rates_pct >= 0 ? "+" : ""}${c20.rates_pct}%</strong></span>
          <span class="cook-contrib-pill">리스크(VIX·HY) <strong>${c20.risk_pct >= 0 ? "+" : ""}${c20.risk_pct}%</strong></span>
          <span class="cook-contrib-pill">원자재(유가·구리) <strong>${c20.cmdty_pct >= 0 ? "+" : ""}${c20.cmdty_pct}%</strong></span>
          <span class="cook-contrib-pill" style="border-color:var(--primary);">순수 잔차 <strong>${c20.resid_pct >= 0 ? "+" : ""}${c20.resid_pct}%</strong></span>
          <span class="cook-contrib-pill">금리차 10bp 민감도 <strong>${d.beta_10bp_pct >= 0 ? "+" : ""}${d.beta_10bp_pct}%</strong></span>
        </div>`
          : "";

      box.innerHTML = `
        <div class="cook-chart-head">
          <div>
            <strong style="font-size:14.8px;">📈 ${escapeHtml(d.pair)} 적정환율 추이 (${escapeHtml(d.window)} · ${escapeHtml(d.spread_label)})</strong>
            <span class="cook-badge cook-badge-neutral" style="margin-left:6px;">${escapeHtml(d.verdict_label)}</span>
          </div>
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
            <div class="cook-chart-legend">
              <span><i class="cook-legend-dot" style="background:var(--text);"></i>실제 환율 (${fmtCookVal(d.actual_fx, "%")})</span>
              <span><i class="cook-legend-dot" style="background:#38bdf8;"></i>다요인 적정 (${fmtCookVal(d.fair_multi_fx, "%")} · Adj R² ${d.adj_r2_multi}%)</span>
              <span><i class="cook-legend-dot" style="background:#f59e0b;"></i>순수 금리차 적정 (${fmtCookVal(d.fair_fx, "%")} · R² ${d.r2_90d}%)</span>
            </div>
            <button class="cook-mini-btn" data-close-disloc-chart="1">닫기 ✕</button>
          </div>
        </div>
        <div class="cook-chart-grid">
          <div class="cook-svg-box">
            <div class="cook-svg-title">실제 환율 vs 다요인 · 금리차 적정 환율 (${dates.length}영업일)</div>
            ${pxSvg}
          </div>
          <div class="cook-svg-box">
            <div class="cook-svg-title">잔차 괴리 Z-score 추이 (파란 실선: 다요인 · 주황 점선: 금리차 · ±1.5σ 밴드)</div>
            ${zSvg}
          </div>
        </div>
        ${contribHtml}
      `;
    } catch (err) {
      box.innerHTML = `<div class="signal-sub" style="color:var(--rose);">차트 로드 실패: ${escapeHtml(err.message)}</div>`;
    }
  }

  async function runCookAiPricing() {
    const btn = $("cookAiPricingBtn");
    if (!btn) return;
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "⏳ AI 번역 중 (15초)...";
    try {
      const res = await fetch(`${BB_BRIDGE}/cook/ai-pricing`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gemini-3.8-flash-high" }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      await loadCookScan(true);
    } catch (err) {
      alert(`AI 가격 가정 번역 실패: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  }

  async function loadCookHistories() {
    try {
      const [evRes, exRes] = await Promise.all([
        fetch(`${BB_BRIDGE}/cook/history?kind=event`, { cache: "no-store" }),
        fetch(`${BB_BRIDGE}/cook/history?kind=expr`, { cache: "no-store" }),
      ]);
      if (evRes.ok) {
        const j = await evRes.json();
        const items = j.items || [];
        const sel = $("cookEventHistory");
        if (sel && items.length) {
          sel.innerHTML =
            `<option value="">📂 저장된 이벤트 표 (${items.length})</option>` +
            items.map((x) => `<option value="${escapeHtml(x.id)}">${escapeHtml(x.created_at)} · ${escapeHtml(x.title)}</option>`).join("");
          sel.classList.remove("hidden");
        }
      }
      if (exRes.ok) {
        const j = await exRes.json();
        const items = j.items || [];
        const sel = $("cookExprHistory");
        if (sel && items.length) {
          sel.innerHTML =
            `<option value="">📂 저장된 상품 비교표 (${items.length})</option>` +
            items.map((x) => `<option value="${escapeHtml(x.id)}">${escapeHtml(x.created_at)} · ${escapeHtml(x.title)}</option>`).join("");
          sel.classList.remove("hidden");
        }
      }
    } catch {
      // offline ignored
    }
  }

  async function loadCookHistoryDetail(cid, kind) {
    try {
      const res = await fetch(`${BB_BRIDGE}/cook/history/${encodeURIComponent(cid)}`, { cache: "no-store" });
      if (!res.ok) return;
      const item = await res.json();
      if (kind === "event") renderCookEventResult(item);
      else renderCookExprResult(item);
    } catch {
      // ignore
    }
  }

  async function startCookEventMatrix() {
    const ev = ($("cookEventInput")?.value || "").trim();
    if (!ev) {
      alert("분석할 이벤트를 선택하거나 입력해 주세요.");
      return;
    }
    const model = $("cookEventModel")?.value || "gemini-3.8-flash-high";
    const btn = $("cookEventRunBtn");
    const prog = $("cookEventProgress");
    if (btn) btn.disabled = true;
    if (prog) prog.classList.remove("hidden");
    if ($("cookEventProgressStep")) $("cookEventProgressStep").textContent = "이벤트 손익비 표 생성 요청 중...";
    if ($("cookEventProgressLogs")) $("cookEventProgressLogs").textContent = "";

    try {
      const res = await fetch(`${BB_BRIDGE}/cook/event-matrix`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: ev, model }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      pollCookJob(json.job_id, "event");
    } catch (err) {
      if (btn) btn.disabled = false;
      if (prog) prog.classList.add("hidden");
      alert(`요청 실패: ${err.message}`);
    }
  }

  async function startCookExpression() {
    const view = ($("cookExprInput")?.value || "").trim();
    if (!view) {
      alert("고민 중인 매크로/금리/FX 뷰를 입력해 주세요.");
      return;
    }
    const model = $("cookExprModel")?.value || "gemini-3.8-flash-high";
    const btn = $("cookExprRunBtn");
    const prog = $("cookExprProgress");
    if (btn) btn.disabled = true;
    if (prog) prog.classList.remove("hidden");
    if ($("cookExprProgressStep")) $("cookExprProgressStep").textContent = "포지션 후보 60일 상관계수·FITD 비교 중...";
    if ($("cookExprProgressLogs")) $("cookExprProgressLogs").textContent = "";

    try {
      const res = await fetch(`${BB_BRIDGE}/cook/expression`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ view, model }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      pollCookJob(json.job_id, "expr");
    } catch (err) {
      if (btn) btn.disabled = false;
      if (prog) prog.classList.add("hidden");
      alert(`요청 실패: ${err.message}`);
    }
  }

  function pollCookJob(jobId, kind) {
    const timerKey = kind === "event" ? "cookEventPoll" : "cookExprPoll";
    if (state[timerKey]) clearInterval(state[timerKey]);

    const stepEl = $(kind === "event" ? "cookEventProgressStep" : "cookExprProgressStep");
    const logsEl = $(kind === "event" ? "cookEventProgressLogs" : "cookExprProgressLogs");
    const progEl = $(kind === "event" ? "cookEventProgress" : "cookExprProgress");
    const btnEl = $(kind === "event" ? "cookEventRunBtn" : "cookExprRunBtn");

    state[timerKey] = setInterval(async () => {
      try {
        const res = await fetch(`${BB_BRIDGE}/cook/status/${encodeURIComponent(jobId)}`, { cache: "no-store" });
        if (res.status === 404) {
          clearInterval(state[timerKey]);
          state[timerKey] = null;
          if (btnEl) btnEl.disabled = false;
          if (stepEl) stepEl.textContent = "⚠️ 브리지 서버가 재시작되어 이전 작업이 중단되었습니다. 다시 실행해 주세요.";
          return;
        }
        if (!res.ok) return;
        const job = await res.json();
        if (stepEl) stepEl.textContent = job.step || "처리 중...";
        if (logsEl) logsEl.textContent = (job.logs || []).join("\n");
        if (job.status === "done") {
          clearInterval(state[timerKey]);
          state[timerKey] = null;
          if (progEl) progEl.classList.add("hidden");
          if (btnEl) btnEl.disabled = false;
          if (kind === "event") renderCookEventResult(job.result);
          else renderCookExprResult(job.result);
          loadCookHistories();
        } else if (job.status === "error") {
          clearInterval(state[timerKey]);
          state[timerKey] = null;
          if (btnEl) btnEl.disabled = false;
          if (stepEl) stepEl.textContent = `❌ 오류: ${job.error || "생성 실패"}`;
        }
      } catch {
        // transient poll error ignored
      }
    }, 1800);
  }

  function renderCookEventResult(d) {
    const box = $("cookEventResult");
    if (!box || !d) return;
    const assets = d.assets || [];
    const scenarios = d.scenarios || [];
    const verd = d.asymmetry_verdict || {};
    const checks = d.rnr_checks || [];
    const nextView = d.suggested_view_for_expression || d.event_title || "";

    box.innerHTML = `
      <div class="cook-summary-box">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
          <h4 style="font-size:16px;">🎯 ${escapeHtml(d.event_title || "")}</h4>
          <span class="signal-sub">${escapeHtml(d.event_date_hint || "")} · BB ${escapeHtml(d.bb_as_of || "-")} · ${escapeHtml(d.model || "")}</span>
        </div>
        <div style="font-size:13.2px;margin-bottom:6px;"><strong>💡 지금 가격에 이미 반영된 가정:</strong> ${escapeHtml(d.priced_in_summary || "")}</div>
        ${d.consensus_line ? `<div style="font-size:12.6px;color:var(--text-muted);"><strong>📌 컨센서스 vs 체감:</strong> ${escapeHtml(d.consensus_line)}</div>` : ""}
      </div>

      <div class="cook-table-wrap">
        <table class="cook-table">
          <thead>
            <tr>
              <th>경우의 수 (확률)</th>
              <th>발생 조건 (숫자·문구)</th>
              ${assets.map((a) => `<th class="num">${escapeHtml(a)}</th>`).join("")}
              <th>핵심 반응</th>
            </tr>
          </thead>
          <tbody>
            ${scenarios
              .map(
                (sc) => `
              <tr class="cook-scen-row-${escapeHtml(sc.key || "base")}">
                <td style="white-space:nowrap;"><strong>${escapeHtml(sc.label)}</strong><div style="font-size:11.5px;color:var(--text-muted);">확률 ${sc.prob_pct ?? "-"}%</div></td>
                <td style="min-width:190px;font-size:12.3px;">${escapeHtml(sc.trigger || "")}</td>
                ${assets.map((_, idx) => `<td class="num"><strong>${escapeHtml((sc.moves || [])[idx] || "-")}</strong></td>`).join("")}
                <td style="min-width:170px;font-size:12.2px;color:var(--text-muted);">${escapeHtml(sc.note || "")}</td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>

      <div class="cook-verdict-box">
        <h4>⚖️ 손익비 결론: ${escapeHtml(verd.favored_side || "")}</h4>
        <p style="font-size:13.2px;line-height:1.6;">${escapeHtml(verd.why || "")}</p>
        <div style="margin-top:8px;font-size:12.5px;display:flex;flex-direction:column;gap:4px;">
          ${verd.best_watch_point ? `<div><strong>👀 발표 직후 1순위 체크:</strong> ${escapeHtml(verd.best_watch_point)}</div>` : ""}
          ${verd.fitd_alignment ? `<div><strong>📊 FITD 퀀트 정렬:</strong> ${escapeHtml(verd.fitd_alignment)}</div>` : ""}
        </div>
        <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-bb btn-sm" data-cook-to-expr="${escapeHtml(nextView)}">🧪 이 결론으로 어떤 상품 들어갈지 비교하기 →</button>
          <button class="btn btn-ghost btn-sm" data-cook-to-bb="${escapeHtml(d.event_title || "")} 심층 프리뷰 및 전략 분석">🔬 BB 심층 보고서로 확장</button>
        </div>
      </div>

      ${
        checks.length
          ? `<div class="cook-warn-box">
              <h4>🧠 사전에 의심해볼 함정 (체크리스트)</h4>
              <ul>${checks.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}</ul>
            </div>`
          : ""
      }
    `;
  }

  function renderCookExprResult(d) {
    const box = $("cookExprResult");
    if (!box || !d) return;
    const top = d.top_pick || {};
    const cands = d.candidates || [];
    const warns = d.blindspot_warnings || [];

    box.innerHTML = `
      <div class="cook-verdict-box" style="margin-top:0;margin-bottom:14px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:6px;">
          <h4>🏆 1순위 추천 모양: ${escapeHtml(top.instrument || "")} (${escapeHtml(top.direction || "")})</h4>
          <span class="signal-sub">BB ${escapeHtml(d.bb_as_of || "-")} · ${escapeHtml(d.model || "")}</span>
        </div>
        <p style="font-size:13.3px;line-height:1.6;">${escapeHtml(top.one_liner || "")}</p>
        ${d.regime_context ? `<div style="margin-top:8px;font-size:12.4px;color:var(--text-muted);"><strong>⚡ 현재 시장 레짐 맥락:</strong> ${escapeHtml(d.regime_context)}</div>` : ""}
        ${
          d.bb_research_topic
            ? `<div style="margin-top:10px;"><button class="btn btn-bb btn-sm" data-cook-to-bb="${escapeHtml(d.bb_research_topic)}">🔬 1순위 아이디어로 BB 심층 리서치 돌리기</button></div>`
            : ""
        }
      </div>

      <div class="cook-table-wrap">
        <table class="cook-table">
          <thead>
            <tr>
              <th>등급</th>
              <th>상품 · 모양</th>
              <th>캐리 유불리</th>
              <th>달러·미채 휘둘림 (60D 실측)</th>
              <th>FITD 퀀트</th>
              <th>장점 / 취약점</th>
              <th>뷰가 틀렸다는 신호</th>
            </tr>
          </thead>
          <tbody>
            ${cands
              .map((c) => {
                const g = String(c.grade || "B").toUpperCase().slice(0, 1);
                const noise = String(c.macro_noise_exposure || "");
                const nCls = noise.includes("낮") ? "cook-badge-align" : noise.includes("높") ? "cook-badge-clash" : "cook-badge-silent";
                return `
                  <tr>
                    <td><span class="cook-grade cook-grade-${escapeHtml(g)}">${escapeHtml(g)}</span></td>
                    <td style="min-width:155px;">
                      <strong>${escapeHtml(c.instrument || "")}</strong>
                      <div style="font-size:11.5px;color:var(--primary);">${escapeHtml(c.direction || "")}</div>
                      <div style="font-size:11px;color:var(--text-dim);">${escapeHtml(c.category || "")}</div>
                    </td>
                    <td style="min-width:120px;font-size:12.3px;">${escapeHtml(c.carry_eval || "")}</td>
                    <td style="min-width:140px;">
                      <span class="cook-badge ${nCls}">외생 노출: ${escapeHtml(noise || "-")}</span>
                      <div style="font-size:11.5px;color:var(--text-muted);margin-top:4px;font-variant-numeric:tabular-nums;">
                        DXY ${c.corr_dxy_60d ?? "-"} · UST10Y ${c.corr_ust10_60d ?? "-"}
                      </div>
                    </td>
                    <td style="min-width:125px;font-size:12.2px;">${escapeHtml(c.fitd_match || "")}</td>
                    <td style="min-width:210px;font-size:12.2px;line-height:1.5;">
                      <div><strong style="color:var(--green);">+</strong> ${escapeHtml(c.pros || "")}</div>
                      <div style="margin-top:3px;"><strong style="color:var(--rose);">-</strong> ${escapeHtml(c.cons || "")}</div>
                    </td>
                    <td style="min-width:160px;font-size:12px;color:var(--text-muted);">${escapeHtml(c.invalidation_hint || "")}</td>
                  </tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>

      ${
        warns.length
          ? `<div class="cook-warn-box">
              <h4>⚠️ 과거 복기 기준 주의할 함정</h4>
              <ul>${warns.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul>
            </div>`
          : ""
      }
    `;
  }

  initTheme();
  bindEvents();
  loadData();
  if (IS_BRIDGE_HOST) checkBbBridgeHealth();
})();
