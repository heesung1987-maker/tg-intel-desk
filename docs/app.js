(() => {
  const DEFAULT_OWNER = "heesung1987-maker";
  const DEFAULT_REPO = "tg-intel-desk";
  const WORKFLOW_FILE = "sync-telegram.yml";
  const STORAGE_KEYS = {
    owner: "tg_intel_owner",
    repo: "tg_intel_repo",
    pat: "tg_intel_pat",
    theme: "tg_intel_theme",
  };

  const state = {
    data: null,
    flatItems: [],
    navMode: "tree", // 'tree' | 'rooms'
    selected: { type: "all", l1: null, l2: null, roomId: null, label: "전체 인사이트" },
    expandedL1: new Set(),
    search: "",
    periodDays: "all",
    importance: "all",
    onlyNew: false,
    sort: "date",
    briefCollapsed: false,
    pollTimer: null,
  };

  // DOM helpers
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
  async function loadData(bustCache = false) {
    const url = bustCache ? `data/intel.json?t=${Date.now()}` : "data/intel.json";
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      state.data = json;
      indexFlatItems(json);

      if (state.expandedL1.size === 0 && Array.isArray(json.tree)) {
        json.tree.forEach((l1) => state.expandedL1.add(l1.id));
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

      if (state.onlyNew && !item.is_new) return false;

      if (state.importance === "high" && item.importance !== "high") return false;
      if (state.importance === "medium" && item.importance === "low") return false;

      if (periodMs && item.date) {
        const ts = new Date(`${item.date}T00:00:00+09:00`).getTime();
        if (!Number.isNaN(ts) && now - ts > periodMs + 86400 * 1000) return false;
      }

      if (q) {
        const haystack = [
          item.title,
          item.summary,
          item._l1Label,
          item._l2Label,
          ...(item.bullets || []),
          ...(item.tags || []),
          ...(item.sources || []).map((s) => `${s.room_name} ${s.excerpt || ""}`),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      return true;
    });

    const impRank = { high: 0, medium: 1, low: 2 };
    items.sort((a, b) => {
      if (state.sort === "importance") {
        const diff = (impRank[a.importance] ?? 1) - (impRank[b.importance] ?? 1);
        if (diff !== 0) return diff;
      }
      return (b.date || "").localeCompare(a.date || "") || (b.added_at || "").localeCompare(a.added_at || "");
    });

    return items;
  }

  // Rendering
  function renderAll() {
    const data = state.data;
    if (!data) return;

    $("sampleBanner").classList.toggle("hidden", !data.is_sample);

    const updatedTxt = formatKstDateTime(data.updated_at);
    const checkedTxt = formatKstDateTime(data.last_checked_at || data.updated_at);
    $("syncMeta").textContent = `반영 ${updatedTxt} · 확인 ${checkedTxt}`;

    const stats = data.stats || {};
    $("statTotalItems").textContent = stats.total_items ?? state.flatItems.length;
    $("statNewItems").textContent = `+${stats.new_items ?? 0}`;
    $("statHighItems").textContent = stats.high_items ?? 0;
    $("statRooms").textContent = `${stats.active_rooms ?? 0} / ${stats.scanned_rooms ?? 0}`;

    renderBrief(data.daily_brief || []);
    renderSidebar();
    renderCards();
    renderSettingsRoomList(data.rooms_index || []);
  }

  function renderBrief(briefs) {
    const sec = $("briefSection");
    if (!briefs.length) {
      sec.classList.add("hidden");
      return;
    }
    sec.classList.remove("hidden");
    const list = $("briefList");
    list.classList.toggle("hidden", state.briefCollapsed);
    $("toggleBriefBtn").textContent = state.briefCollapsed ? "펼치기" : "접기";
    list.innerHTML = briefs.map((line) => `<li>${escapeHtml(line)}</li>`).join("");
  }

  function renderSidebar() {
    const nav = $("treeNav");
    $("tabTree").classList.toggle("active", state.navMode === "tree");
    $("tabRooms").classList.toggle("active", state.navMode === "rooms");
    $("treeControls").classList.toggle("hidden", state.navMode !== "tree");

    if (state.navMode === "tree") {
      renderTopicTree(nav);
    } else {
      renderRoomList(nav);
    }
  }

  function renderTopicTree(nav) {
    const tree = state.data?.tree || [];
    if (!tree.length) {
      nav.innerHTML = `<div class="empty-state" style="padding:24px;">아직 수집된 트리가 없습니다.</div>`;
      return;
    }

    const html = tree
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

    nav.innerHTML = html;
  }

  function renderRoomList(nav) {
    const rooms = (state.data?.rooms_index || []).filter((r) => r.item_count > 0);
    if (!rooms.length) {
      nav.innerHTML = `<div class="empty-state" style="padding:24px;">정리된 대화방이 없습니다.</div>`;
      return;
    }

    const groups = { channel: [], group: [], user: [] };
    rooms.forEach((r) => {
      (groups[r.type] || groups.group).push(r);
    });

    const allRow = `
      <div class="tree-node-row ${state.selected.type === "all" ? "active" : ""}" data-action="select-all">
        <span class="tree-label">📋 전체 대화방 보기</span>
        <span class="count-pill">${state.flatItems.length}</span>
      </div>`;

    const sections = ["channel", "group", "user"]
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
                   data-label="${escapeHtml(`${roomTypeIcon(t)} ${r.name}`)}">
                <span class="tree-label">${roomTypeIcon(t)} ${escapeHtml(r.name)}</span>
                <span class="tree-badges">
                  ${r.new_count > 0 ? `<span class="new-dot"></span>` : ""}
                  <span class="count-pill">${r.item_count}</span>
                </span>
              </div>`;
          })
          .join("");
        return `<div class="room-group-title">${roomTypeLabel(t)} (${groups[t].length})</div>${rows}`;
      })
      .join("");

    nav.innerHTML = allRow + sections;
  }

  function renderCards() {
    const items = getFilteredItems();
    $("breadcrumb").textContent = state.selected.label;
    $("resultCount").textContent = `${items.length}건`;

    const container = $("cardsContainer");
    if (!items.length) {
      container.innerHTML = `
        <div class="empty-state">
          <p><strong>조건에 맞는 인사이트가 없습니다.</strong></p>
          <p style="margin-top:6px;font-size:13px;">검색어나 필터를 완화하거나 다른 트리 노드를 선택해 보세요.</p>
        </div>`;
      return;
    }

    container.innerHTML = items
      .map((item) => {
        const bulletsHtml = (item.bullets || []).length
          ? `<ul class="card-bullets">${item.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>`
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
            if (s.link) {
              return `<a class="source-pill" href="${escapeHtml(s.link)}" target="_blank" rel="noopener">${label} ↗</a>`;
            }
            return `<span class="source-pill">${label}</span>`;
          })
          .join("");

        const excerptsHtml = hasExcerpts
          ? `<div class="excerpts-box hidden" id="excerpt-${escapeHtml(item.id)}">
              ${sources
                .filter((s) => s.excerpt)
                .map(
                  (s) => `
                  <div class="excerpt-item">
                    <strong>${roomTypeIcon(s.room_type)} ${escapeHtml(s.room_name)}</strong>
                    <span>${escapeHtml(s.excerpt)}</span>
                  </div>`
                )
                .join("")}
            </div>`
          : "";

        return `
          <article class="insight-card ${item.is_new ? "is-new" : ""}">
            <div class="card-meta-top">
              <div class="card-meta-left">
                <span class="cat-chip">${escapeHtml(item._l1Label)} › ${escapeHtml(item._l2Label)}</span>
                <span class="badge badge-${escapeHtml(item.importance)}">${escapeHtml(item.importance)}</span>
                ${item.is_new ? `<span class="badge badge-new">NEW</span>` : ""}
              </div>
              <span class="card-date">${escapeHtml(item.date || "")}</span>
            </div>

            <h3 class="card-title">${escapeHtml(item.title)}</h3>
            <p class="card-summary">${escapeHtml(item.summary)}</p>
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
          <span>${roomTypeIcon(r.type)} ${escapeHtml(r.name)} <small style="color:var(--text-dim);">(${r.item_count}건)</small></span>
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
      if (attempts > 60) {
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
          showProgress("텔레그램 수집 및 Gemini AI 트리 분류 진행 중...", latest.html_url, true);
        } else if (latest.status === "completed") {
          clearInterval(state.pollTimer);
          if (latest.conclusion === "success") {
            showProgress("분석 완료! GitHub Pages 배포 반영 대기 중 (약 25초)...", latest.html_url, true);
            setTimeout(async () => {
              await loadData(true);
              showProgress("✅ 최신 텔레그램 정보가 대시보드에 반영되었습니다!", latest.html_url, false);
            }, 25000);
          } else {
            showProgress(`❌ 실행이 '${latest.conclusion}' 상태로 종료되었습니다. 로그를 확인해 주세요.`, latest.html_url, false);
          }
        }
      } catch {
        // 일시적 네트워크 오류는 다음 폴링에서 재시도
      }
    }, 5000);
  }

  // Modals & Mobile Drawer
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
      renderSidebar();
      renderCards();
      closeMobileSidebar();
    });

    // Search & Filters
    $("searchInput").addEventListener("input", (e) => {
      state.search = e.target.value;
      $("clearSearchBtn").classList.toggle("hidden", !state.search);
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
    $("sortSelect").addEventListener("change", (e) => {
      state.sort = e.target.value;
      renderCards();
    });

    $("toggleBriefBtn").addEventListener("click", () => {
      state.briefCollapsed = !state.briefCollapsed;
      renderBrief(state.data?.daily_brief || []);
    });

    // Card delegation (tags & excerpts)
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

    // Modals
    $("updateBtn").addEventListener("click", () => openModal("updateModal"));
    $("settingsBtn").addEventListener("click", () => openModal("settingsModal"));
    $("progressDismissBtn").addEventListener("click", () => $("progressBar").classList.add("hidden"));

    document.querySelectorAll(".close-modal").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.close));
    });

    $("confirmUpdateBtn").addEventListener("click", () => {
      const checked = document.querySelector("input[name='syncOption']:checked");
      const [mode, days] = (checked?.value || "incremental:7").split(":");
      triggerGitHubUpdate(mode, days);
    });

    $("saveSettingsBtn").addEventListener("click", () => {
      const owner = $("cfgOwner").value.trim() || DEFAULT_OWNER;
      const repo = $("cfgRepo").value.trim() || DEFAULT_REPO;
      const pat = $("cfgPat").value.trim();
      localStorage.setItem(STORAGE_KEYS.owner, owner);
      localStorage.setItem(STORAGE_KEYS.repo, repo);
      if (pat) localStorage.setItem(STORAGE_KEYS.pat, pat);
      closeModal("settingsModal");
    });

    $("clearPatBtn").addEventListener("click", () => {
      localStorage.removeItem(STORAGE_KEYS.pat);
      $("cfgPat").value = "";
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

  // Boot
  initTheme();
  bindEvents();
  loadData();
})();
