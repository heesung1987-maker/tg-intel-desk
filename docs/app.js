(() => {
  const DEFAULT_OWNER = "heesung1987-maker";
  const DEFAULT_REPO = "tg-intel-desk";
  const WORKFLOW_FILE = "sync-telegram.yml";
  const STORAGE_KEYS = {
    owner: "tg_intel_owner",
    repo: "tg_intel_repo",
    pat: "tg_intel_pat",
    geminiKey: "tg_intel_gemini_key",
    theme: "tg_intel_theme",
  };

  const TIER_RANK = { tier0: 0, tier1: 1, tier2: 2, tier3: 3 };
  const TIER_BADGE = {
    tier0: { label: "T0 R&R", cls: "badge-tier0" },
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
    activeView: "feed",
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

  function escapeHtml(str) {
    return String(str ?? "")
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

  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.theme) || "dark";
    applyTheme(saved);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(STORAGE_KEYS.theme, theme);
    $("themeIcon").textContent = theme === "dark" ? "☀️" : "🌙";
  }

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
      if (state.tierFilter === "t1" && itemTier !== "tier0" && itemTier !== "tier1") return false;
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
        const td = (TIER_RANK[a.tier || "tier3"] ?? 3) - (TIER_RANK[b.tier || "tier3"] ?? 3);
        if (td !== 0) return td;
      } else if (state.sort === "importance") {
        const d = (impRank[a.importance] ?? 1) - (impRank[b.importance] ?? 1);
        if (d !== 0) return d;
      }
      return (b.date || "").localeCompare(a.date || "") || (b.added_at || "").localeCompare(a.added_at || "");
    });

    return items;
  }

  function switchDeskView(view) {
    state.activeView = view;
    document.querySelectorAll(".desk-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === view);
    });
    $("viewFeed").classList.toggle("hidden", view !== "feed");
    $("viewSignals").classList.toggle("hidden", view !== "signals");
    $("viewWeekly").classList.toggle("hidden", view !== "weekly");
    $("viewQa").classList.toggle("hidden", view !== "qa");

    if (view === "signals") renderSignalsDesk();
    if (view === "weekly") renderWeeklyDesk();
    if (view === "qa") updateQaKeyBanner();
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

    const groups = { tier0: [], tier1: [], tier2: [], tier3: [] };
    rooms.forEach((r) => {
      const t = r.tier || "tier3";
      (groups[t] || groups.tier3).push(r);
    });

    const tierLabels = {
      tier0: "⭐ Tier 0 · R&R 최신 주차",
      tier1: "🏦 Tier 1 · 핵심 채권·FX·매크로",
      tier2: "🌐 Tier 2 · 글로벌 전략·외신",
      tier3: "💬 Tier 3 · 일반 채널",
    };

    const allRow = `
      <div class="tree-node-row ${state.selected.type === "all" ? "active" : ""}" data-action="select-all">
        <span class="tree-label">📋 전체 대화방 보기</span>
        <span class="count-pill">${state.flatItems.length}</span>
      </div>`;

    const sections = ["tier0", "tier1", "tier2", "tier3"]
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
    $("breadcrumb").textContent = `${state.selected.label}${assetSuffix}`;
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

    const radarHtml = (sig.consensus_radar || [])
      .map((r) => {
        const diff = r.item_count_7d - (r.prev_count_7d || 0);
        const diffStr = diff > 0 ? `+${diff}` : `${diff}`;
        const houses = (r.tier1_rooms || []).length
          ? `Tier 0/1: ${r.tier1_rooms.slice(0, 3).join(", ")}`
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
                    <td><strong>${escapeHtml(h.room_name)}</strong><div class="signal-sub">${escapeHtml(h.tier.toUpperCase())} · ${h.item_count}건</div></td>
                    <td>${escapeHtml(h.dominant_stance_label)}</td>
                    <td>${escapeHtml((h.assets || []).join(", ") || "-")}</td>
                    <td>${(h.highlights || []).map((x) => `• ${escapeHtml(x.title)}`).join("<br/>")}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>`
      : `<div class="signal-sub">최근 7일 내 Tier 0/1 하우스 데이터가 없습니다.</div>`;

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
          <h3>🏦 Tier 0/1 하우스별 뷰 매트릭스</h3>
          <span class="signal-sub">핵심 채권·FX·매크로 채널 7일 종합</span>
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
        <div class="weekly-block"><h3>4. R&amp;R 주간 핵심</h3>${renderList(r.rnr_highlights)}</div>
        ${
          matrixRows
            ? `<div class="weekly-block">
                <h3>5. 하우스별 뷰 매트릭스</h3>
                <div class="data-table-wrap">
                  <table class="data-table">
                    <thead><tr><th>하우스</th><th>금리 뷰</th><th>FX 뷰</th><th>핵심 콜</th></tr></thead>
                    <tbody>${matrixRows}</tbody>
                  </table>
                </div>
              </div>`
            : ""
        }
        <div class="weekly-block"><h3>6. Thesis Delta (전주 대비 변화)</h3>${renderList(r.thesis_delta)}</div>
        <div class="weekly-block"><h3>7. Next Week Watch</h3>${renderList(r.next_week_watch)}</div>
      </article>
    `;
  }

  function updateQaKeyBanner() {
    const cfg = getGitHubConfig();
    $("qaKeyWarning").classList.toggle("hidden", Boolean(cfg.geminiKey));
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
      if (it.tier === "tier0") score += 4;
      else if (it.tier === "tier1") score += 3;
      else if (it.tier === "tier2") score += 1.5;
      if (it.is_delta) score += 1;
      return { it, score };
    });

    scored.sort((a, b) => b.score - a.score || (b.it.date || "").localeCompare(a.it.date || ""));
    return scored.slice(0, 40).map((x) => x.it);
  }

  async function runResearchQa(questionText) {
    const q = (questionText || $("qaInput").value || "").trim();
    if (!q) return;
    $("qaInput").value = q;

    const cfg = getGitHubConfig();
    if (!cfg.geminiKey) {
      updateQaKeyBanner();
      openModal("settingsModal");
      return;
    }

    const resBox = $("qaResult");
    resBox.classList.remove("hidden");
    resBox.textContent = "누적 인사이트에서 관련 자료를 검색해 Gemini가 분석 중입니다...";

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

    const prompt = `당신은 매크로·금리·FX 수석 리서치 애널리스트입니다.
반드시 아래 [수집된 리서치 자료]에 근거해서 사용자 질문에 구조화하여 한국어로 답변하세요.
- Tier 0(R&R)과 Tier 1 채권·FX·매크로 하우스 의견을 최우선으로 인용하고, 출처 채널명과 날짜를 괄호로 밝혀주세요.
- 의견이 엇갈리는 부분은 하우스별로 대비해 설명하세요.
- 자료에 없는 내용은 추측하지 말고 자료 부재를 명시하세요.

[사용자 질문]
${q}

[수집된 리서치 자료 (${contextItems.length}건)]
${JSON.stringify(contextItems)}`;

    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(cfg.geminiKey)}`;
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.25 },
        }),
      });
      if (!resp.ok) {
        const err = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${err.slice(0, 200)}`);
      }
      const data = await resp.json();
      const answer =
        data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("\n").trim() ||
        "응답을 생성하지 못했습니다.";
      resBox.textContent = answer;
    } catch (err) {
      resBox.textContent = `질의 실패: ${err.message}\n(설정에서 Gemini API 키와 무료 티어 한도를 확인해 주세요.)`;
    }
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
    if (!cfg.pat) {
      openModal("settingsModal");
      return;
    }

    closeModal("updateModal");
    showProgress("GitHub Actions 워크플로 실행을 요청하는 중...", null, true);

    const headers = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${cfg.pat}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    };

    const dispatchTime = Date.now() - 5000;
    const dispatchUrl = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/actions/workflows/${WORKFLOW_FILE}/dispatches`;

    try {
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
      pollWorkflowRun(cfg, headers, dispatchTime);
    } catch (err) {
      showProgress(`업데이트 요청 실패: ${err.message}`, null, false);
    }
  }

  function pollWorkflowRun(cfg, headers, dispatchTime) {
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
        const runsUrl = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/actions/workflows/${WORKFLOW_FILE}/runs?per_page=3`;
        const res = await fetch(runsUrl, { headers, cache: "no-store" });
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
            showProgress("분석 완료! GitHub Pages 배포 반영 대기 중 (약 25초)...", latest.html_url, true);
            setTimeout(async () => {
              await loadData(true);
              showProgress("✅ 최신 FICC 인사이트와 시그널이 대시보드에 반영되었습니다!", latest.html_url, false);
            }, 25000);
          } else {
            showProgress(`❌ 실행이 '${latest.conclusion}' 상태로 종료되었습니다. 로그를 확인해 주세요.`, latest.html_url, false);
          }
        }
      } catch {
        // 일시적 네트워크 오류 무시
      }
    }, 5000);
  }

  function openModal(id) {
    const cfg = getGitHubConfig();
    if (id === "updateModal") {
      $("patWarningBox").classList.toggle("hidden", Boolean(cfg.pat));
      $("confirmUpdateBtn").disabled = !cfg.pat;
      $("directActionsLink").href = `https://github.com/${cfg.owner}/${cfg.repo}/actions/workflows/${WORKFLOW_FILE}`;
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
      if (e.key === "Enter") runResearchQa();
    });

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
      if (e.key === "/" && document.activeElement.tagName !== "INPUT") {
        e.preventDefault();
        $("searchInput").focus();
      } else if (e.key === "Escape") {
        closeModal("updateModal");
        closeModal("settingsModal");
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
  }

  initTheme();
  bindEvents();
  loadData();
})();
