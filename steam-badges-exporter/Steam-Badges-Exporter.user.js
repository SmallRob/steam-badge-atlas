// ==UserScript==
// @name         Steam Badge Exporter - SteamCardExchange 勋章导出器
// @namespace    https://github.com/SmallRob/steam-badge-atlas
// @homepageURL  https://github.com/SmallRob/steam-badge-atlas
// @license      LicenseRef-MITNC-1.0
// @version      1.0.1
// @description  在 SteamCardExchange.net 一键导出所有游戏勋章/卡牌/表情/背景数据为 JSON/CSV，新增 API 快速收集全部卡牌游戏列表、最大等级信息、标签页 UI 和增强导出
// @author       Steam Badge Exporter
// @match        https://www.steamcardexchange.net/index.php?badgeprices*
// @match        https://www.steamcardexchange.net/index.php?gamepage-appid-*
// @match        https://www.steamcardexchange.net/*
// @grant        GM_xmlhttpRequest
// @grant        GM_download
// @grant        GM_addStyle
// @grant        GM_setValue
// @grant        GM_getValue
// @connect      steamcardexchange.net
// @connect      store.steampowered.com
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // ═══════════════════════════════════════
  //  常量
  // ═══════════════════════════════════════
  const BASE = 'https://www.steamcardexchange.net/index.php';
  const DELAY_MS = 1200; // 请求间隔（毫秒），避免被封
  const CONCURRENCY = 3; // 并发数
  const SCRIPT_VERSION = '1.0.1';

  // v1.0.1: SteamCardExchange GetInventory API（来自 nolddor/steam-badges-db 发现）
  const API_URL = 'https://www.steamcardexchange.net/api/request.php?GetInventory';
  const API_CACHE_KEY = 'sbe_api_cache';
  const API_CACHE_TTL = 24 * 60 * 60 * 1000; // 24小时

  // ═══════════════════════════════════════
  //  样式注入
  // ═══════════════════════════════════════
  GM_addStyle(`
    #sbe-panel {
      position: fixed; top: 12px; right: 12px; z-index: 99999;
      background: linear-gradient(180deg, #1b2838, #16202d);
      border: 1px solid rgba(79, 195, 247, 0.4); border-radius: 14px;
      padding: 0; width: 420px; max-width: calc(100vw - 24px);
      box-shadow: 0 12px 48px rgba(0,0,0,.6); color: #c7d5e0;
      font-family: 'Motiva Sans', 'Segoe UI', system-ui, sans-serif;
      font-size: 13px; transition: opacity .3s, width .3s;
      overflow: hidden;
    }
    #sbe-panel.collapsed { width: auto; }
    #sbe-panel.collapsed .sbe-body { display: none; }

    /* ===== 头部 ===== */
    .sbe-header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 14px 16px 10px; background: linear-gradient(135deg, #1b2838, #1a3a4a);
      border-bottom: 1px solid rgba(79, 195, 247, 0.15);
    }
    .sbe-header-left { display: flex; align-items: center; gap: 8px; }
    .sbe-header-icon { width: 24px; height: 24px; color: #4fc3f7; flex-shrink: 0; }
    .sbe-header-title { font-weight: 700; font-size: 15px; color: #e8eef4; }
    .sbe-header-ver { font-size: 10px; color: #4fc3f7; background: rgba(79,195,247,0.12); padding: 2px 6px; border-radius: 4px; font-weight: 600; }
    .sbe-close { background: none; border: none; color: #8f98a0; font-size: 18px; cursor: pointer; padding: 0 4px; line-height: 1; }
    .sbe-close:hover { color: #fff; }

    /* ===== 标签页 ===== */
    .sbe-tabs {
      display: flex; gap: 0; background: rgba(0,0,0,0.2); border-bottom: 1px solid rgba(255,255,255,0.06);
    }
    .sbe-tab {
      flex: 1; padding: 9px 4px; text-align: center; font-size: 12px; font-weight: 600;
      cursor: pointer; color: #8f98a0; border-bottom: 2px solid transparent; transition: all .2s;
      display: flex; align-items: center; justify-content: center; gap: 4px;
    }
    .sbe-tab:hover { color: #c7d5e0; background: rgba(255,255,255,0.03); }
    .sbe-tab.active { color: #4fc3f7; border-bottom-color: #4fc3f7; background: rgba(79,195,247,0.05); }
    .sbe-tab svg { width: 13px; height: 13px; }
    .sbe-tab-badge {
      background: #4fc3f7; color: #0d1225; font-size: 9px; font-weight: 700;
      padding: 1px 5px; border-radius: 8px; min-width: 14px; text-align: center;
    }

    /* ===== 标签页内容 ===== */
    .sbe-tab-content { display: none; padding: 14px 16px; }
    .sbe-tab-content.active { display: block; }

    /* ===== 统计网格 ===== */
    .sbe-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-bottom: 12px; }
    .sbe-stat { background: rgba(0,0,0,.3); border: 1px solid rgba(255,255,255,0.04); border-radius: 8px; padding: 8px 4px; text-align: center; }
    .sbe-stat-val { font-size: 18px; font-weight: 700; line-height: 1.2; }
    .sbe-stat-lbl { font-size: 9px; color: #8f98a0; margin-top: 2px; }
    .sbe-stat--accent .sbe-stat-val { color: #4fc3f7; }
    .sbe-stat--success .sbe-stat-val { color: #66bb6a; }
    .sbe-stat--warning .sbe-stat-val { color: #ffa726; }
    .sbe-stat--danger .sbe-stat-val { color: #ef5350; }

    /* ===== 进度条 ===== */
    .sbe-progress { height: 6px; background: #0d1225; border-radius: 3px; overflow: hidden; margin-bottom: 8px; }
    .sbe-progress-bar { height: 100%; background: linear-gradient(90deg, #4fc3f7, #66bb6a); border-radius: 3px; transition: width .3s; width: 0%; }
    .sbe-status { font-size: 11px; color: #8f98a0; margin-bottom: 8px; min-height: 16px; }

    /* ===== 按钮组 ===== */
    .sbe-row { display: flex; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
    .sbe-btn {
      flex: 1; min-width: 70px; padding: 8px 10px; border: none; border-radius: 8px;
      font-size: 12px; font-weight: 600; cursor: pointer; transition: all .2s;
      color: #fff; text-align: center; display: flex; align-items: center; justify-content: center; gap: 4px;
    }
    .sbe-btn:disabled { opacity: .4; cursor: not-allowed; }
    .sbe-btn svg { width: 13px; height: 13px; }
    .sbe-btn-primary { background: linear-gradient(135deg, #4fc3f7, #0288d1); }
    .sbe-btn-primary:hover:not(:disabled) { background: linear-gradient(135deg, #81d4fa, #039be5); transform: translateY(-1px); }
    .sbe-btn-success { background: linear-gradient(135deg, #66bb6a, #2e7d32); }
    .sbe-btn-success:hover:not(:disabled) { background: linear-gradient(135deg, #81c784, #388e3c); transform: translateY(-1px); }
    .sbe-btn-warning { background: linear-gradient(135deg, #ffa726, #e65100); }
    .sbe-btn-warning:hover:not(:disabled) { background: linear-gradient(135deg, #ffb74d, #ef6c00); transform: translateY(-1px); }
    .sbe-btn-danger { background: linear-gradient(135deg, #ef5350, #c62828); }
    .sbe-btn-danger:hover:not(:disabled) { background: linear-gradient(135deg, #e57373, #d32f2f); transform: translateY(-1px); }
    .sbe-btn-purple { background: linear-gradient(135deg, #ab47bc, #6a1b9a); }
    .sbe-btn-purple:hover:not(:disabled) { background: linear-gradient(135deg, #ba68c8, #7b1fa2); transform: translateY(-1px); }
    .sbe-btn-cyan { background: linear-gradient(135deg, #26c6da, #00838f); }
    .sbe-btn-cyan:hover:not(:disabled) { background: linear-gradient(135deg, #4dd0e1, #0097a7); transform: translateY(-1px); }

    /* ===== 下拉选择 ===== */
    .sbe-select {
      width: 100%; padding: 7px 10px; background: #0d1225; border: 1px solid #334155;
      border-radius: 8px; color: #c7d5e0; font-size: 12px; margin-bottom: 8px; cursor: pointer;
    }
    .sbe-select:focus { border-color: #4fc3f7; outline: none; }

    /* ===== 搜索框 ===== */
    .sbe-search-wrap { position: relative; margin-bottom: 8px; }
    .sbe-search-wrap svg { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); width: 14px; height: 14px; color: #8f98a0; pointer-events: none; }
    .sbe-search {
      width: 100%; padding: 7px 10px 7px 32px; background: #0d1225; border: 1px solid #334155;
      border-radius: 8px; color: #c7d5e0; font-size: 12px; box-sizing: border-box;
    }
    .sbe-search:focus { border-color: #4fc3f7; outline: none; }

    /* ===== 游戏列表表格 ===== */
    .sbe-game-list {
      max-height: 280px; overflow-y: auto; background: rgba(0,0,0,.2); border-radius: 8px;
      border: 1px solid rgba(255,255,255,0.04); margin-bottom: 8px;
    }
    .sbe-game-list::-webkit-scrollbar { width: 5px; }
    .sbe-game-list::-webkit-scrollbar-thumb { background: #334155; border-radius: 3px; }
    .sbe-game-list::-webkit-scrollbar-track { background: transparent; }
    .sbe-game-item {
      display: grid; grid-template-columns: 28px 1fr 60px 70px; gap: 6px; align-items: center;
      padding: 6px 10px; border-bottom: 1px solid rgba(255,255,255,0.03); font-size: 11px;
      transition: background .15s; cursor: default;
    }
    .sbe-game-item:hover { background: rgba(79,195,247,0.06); }
    .sbe-game-item:last-child { border-bottom: none; }
    .sbe-game-num { color: #8f98a0; font-size: 10px; text-align: right; }
    .sbe-game-name { color: #c7d5e0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .sbe-game-maxlvl { color: #ffa726; font-size: 10px; font-weight: 600; text-align: center; }
    .sbe-game-source { font-size: 9px; text-align: center; padding: 1px 4px; border-radius: 3px; font-weight: 600; }
    .sbe-game-source--api { background: rgba(79,195,247,0.12); color: #4fc3f7; }
    .sbe-game-source--page { background: rgba(102,187,106,0.12); color: #66bb6a; }
    .sbe-game-source--fetched { background: rgba(171,71,188,0.12); color: #ab47bc; }
    .sbe-game-list-empty { text-align: center; padding: 30px 16px; color: #8f98a0; font-size: 12px; }

    /* ===== 日志 ===== */
    .sbe-log {
      max-height: 160px; overflow-y: auto; background: rgba(0,0,0,.25); border-radius: 8px;
      padding: 8px 10px; font-size: 10px; color: #6d7a88; line-height: 1.7;
      border: 1px solid rgba(255,255,255,0.03);
    }
    .sbe-log::-webkit-scrollbar { width: 4px; }
    .sbe-log::-webkit-scrollbar-thumb { background: #334155; border-radius: 2px; }

    /* ===== 导出选项 ===== */
    .sbe-export-section { margin-bottom: 12px; }
    .sbe-export-section-title { font-size: 11px; font-weight: 600; color: #8f98a0; margin-bottom: 6px; text-transform: uppercase; letter-spacing: 0.5px; }
    .sbe-export-info { font-size: 10px; color: #6d7a88; margin-top: 4px; }

    /* ===== 信息提示 ===== */
    .sbe-info-box {
      background: rgba(79,195,247,0.06); border: 1px solid rgba(79,195,247,0.15);
      border-radius: 8px; padding: 8px 10px; font-size: 11px; color: #8f98a0; margin-bottom: 8px; line-height: 1.5;
    }
    .sbe-info-box--warning { background: rgba(255,167,38,0.06); border-color: rgba(255,167,38,0.15); color: #ffa726; }

    /* ===== 折叠按钮 ===== */
    .sbe-toggle {
      position: fixed; top: 12px; right: 12px; z-index: 99998;
      background: #1b2838; border: 1px solid #4fc3f7; border-radius: 10px;
      padding: 8px 14px; color: #4fc3f7; font-size: 13px; font-weight: 700;
      cursor: pointer; display: none; box-shadow: 0 4px 16px rgba(0,0,0,.4);
    }
    .sbe-toggle:hover { background: #243447; }

    /* ===== 响应式 ===== */
    @media (max-width: 480px) {
      #sbe-panel { width: calc(100vw - 16px); right: 8px; top: 8px; }
      .sbe-stats { grid-template-columns: repeat(2, 1fr); }
      .sbe-game-item { grid-template-columns: 24px 1fr 50px 60px; }
    }
  `);

  // ═══════════════════════════════════════
  //  状态管理
  // ═══════════════════════════════════════
  const state = {
    running: false,
    paused: false,
    cancelled: false,
    games: [],       // 从列表页/API 收集的游戏列表
    results: [],     // 已抓取的游戏详情
    total: 0,
    done: 0,
    fail: 0,
    startTime: 0,
    mode: 'badges',  // badges | cards | full
    // v1.0.1: API 和 UI 状态
    activeTab: 'collect',  // collect | fetch | export
    apiGames: {},    // API 获取的游戏 { appId: { name, size } }
    apiLoaded: false,
    apiLoading: false,
    filteredGames: [],  // 搜索/筛选后的列表
    fetchOnlyFiltered: false,  // 仅抓取筛选后的游戏
  };

  // ═══════════════════════════════════════
  //  DOM 工具
  // ═══════════════════════════════════════
  const $ = (s, p = document) => p.querySelector(s);
  const $$ = (s, p = document) => [...p.querySelectorAll(s)];

  function escHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // ═══════════════════════════════════════
  //  日志
  // ═══════════════════════════════════════
  const logEl = () => $('#sbe-log');
  function log(msg) {
    const el = logEl();
    if (!el) return;
    const time = new Date().toLocaleTimeString();
    el.innerHTML += `<div>[${time}] ${escHtml(msg)}</div>`;
    el.scrollTop = el.scrollHeight;
  }

  // ═══════════════════════════════════════
  //  UI 更新
  // ═══════════════════════════════════════
  function updateProgress() {
    const pct = state.total > 0 ? (state.done / state.total * 100) : 0;
    const bar = $('#sbe-progress-bar');
    if (bar) bar.style.width = pct.toFixed(1) + '%';

    const status = $('#sbe-status');
    if (status) {
      const elapsed = ((Date.now() - state.startTime) / 1000).toFixed(0);
      const eta = state.done > 0 ? ((state.total - state.done) * DELAY_MS / 1000 / CONCURRENCY).toFixed(0) : '?';
      status.textContent = `${state.done}/${state.total} (${pct.toFixed(1)}%) | 耗时 ${elapsed}s | 预计剩余 ${eta}s | 失败 ${state.fail}`;
    }

    const sv = $('#sbe-stat-done');
    if (sv) sv.textContent = state.done;
    const sf = $('#sbe-stat-fail');
    if (sf) sf.textContent = state.fail;
    const sr = $('#sbe-stat-remain');
    if (sr) sr.textContent = Math.max(0, state.total - state.done);
    const st = $('#sbe-stat-total');
    if (st) st.textContent = state.total;

    // v1.0.1: 同步更新收集标签和导出标签
    updateExportButtons();
  }

  function setButtons(running) {
    ['sbe-btn-list', 'sbe-btn-start', 'sbe-btn-api'].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = running;
    });
    const pauseBtn = document.getElementById('sbe-btn-pause');
    if (pauseBtn) {
      pauseBtn.disabled = !running;
      pauseBtn.innerHTML = state.paused
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg> 继续'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg> 暂停';
    }
    const cancelBtn = document.getElementById('sbe-btn-cancel');
    if (cancelBtn) cancelBtn.disabled = !running;

    // v1.0.1: 抓取完成后启用导出按钮
    if (!running && state.results.length > 0) {
      const jsonBtn = document.getElementById('sbe-export-json');
      const csvBtn = document.getElementById('sbe-export-csv');
      if (jsonBtn) jsonBtn.disabled = false;
      if (csvBtn) csvBtn.disabled = false;
    }
  }

  // ═══════════════════════════════════════
  //  面板创建
  // ═══════════════════════════════════════
  function createPanel() {
    if ($('#sbe-panel')) return;

    const panel = document.createElement('div');
    panel.id = 'sbe-panel';
    panel.innerHTML = `
      <div class="sbe-header">
        <div class="sbe-header-left">
          <svg class="sbe-header-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="7"/><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"/></svg>
          <div class="sbe-header-title">Steam Badge Exporter</div>
          <div class="sbe-header-ver">v${SCRIPT_VERSION}</div>
        </div>
        <button class="sbe-close" id="sbe-collapse" title="折叠">&minus;</button>
      </div>

      <div class="sbe-tabs">
        <div class="sbe-tab active" data-tab="collect">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>
          收集
          <span class="sbe-tab-badge" id="sbe-tab-badge-collect" style="display:none">0</span>
        </div>
        <div class="sbe-tab" data-tab="fetch">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
          抓取
        </div>
        <div class="sbe-tab" data-tab="export">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          导出
        </div>
      </div>

      <!-- ===== 收集标签页 ===== -->
      <div class="sbe-tab-content active" data-content="collect">
        <div class="sbe-info-box">
          两种收集方式：<strong style="color:#4fc3f7">API 收集</strong>直接获取全部卡牌游戏（含最大等级，推荐）；<strong style="color:#66bb6a">页面收集</strong>从当前 badgeprices 表格解析（含价格信息）。
        </div>
        <div class="sbe-row">
          <button class="sbe-btn sbe-btn-cyan" id="sbe-btn-api" title="通过 GetInventory API 获取全部卡牌游戏">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
            API 收集
          </button>
          <button class="sbe-btn sbe-btn-primary" id="sbe-btn-list" title="从当前 badgeprices 页面表格解析">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
            页面收集
          </button>
        </div>
        <div class="sbe-search-wrap">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>
          <input type="text" class="sbe-search" id="sbe-search" placeholder="搜索游戏名称或 AppID...">
        </div>
        <div class="sbe-game-list" id="sbe-game-list">
          <div class="sbe-game-list-empty">暂无游戏数据，请先点击收集</div>
        </div>
        <div class="sbe-stats" style="grid-template-columns:repeat(3,1fr);margin-bottom:0">
          <div class="sbe-stat sbe-stat--accent"><div class="sbe-stat-val" id="sbe-game-count">0</div><div class="sbe-stat-lbl">已收集</div></div>
          <div class="sbe-stat sbe-stat--success"><div class="sbe-stat-val" id="sbe-game-fetched">0</div><div class="sbe-stat-lbl">已抓取</div></div>
          <div class="sbe-stat sbe-stat--warning"><div class="sbe-stat-val" id="sbe-game-with-maxlvl">0</div><div class="sbe-stat-lbl">含等级</div></div>
        </div>
      </div>

      <!-- ===== 抓取标签页 ===== -->
      <div class="sbe-tab-content" data-content="fetch">
        <div class="sbe-stats">
          <div class="sbe-stat sbe-stat--accent"><div class="sbe-stat-val" id="sbe-stat-done">0</div><div class="sbe-stat-lbl">已完成</div></div>
          <div class="sbe-stat sbe-stat--danger"><div class="sbe-stat-val" id="sbe-stat-fail">0</div><div class="sbe-stat-lbl">失败</div></div>
          <div class="sbe-stat sbe-stat--warning"><div class="sbe-stat-val" id="sbe-stat-remain">0</div><div class="sbe-stat-lbl">剩余</div></div>
          <div class="sbe-stat"><div class="sbe-stat-val" id="sbe-stat-total">0</div><div class="sbe-stat-lbl">总计</div></div>
        </div>
        <div class="sbe-progress"><div class="sbe-progress-bar" id="sbe-progress-bar"></div></div>
        <div class="sbe-status" id="sbe-status">就绪</div>
        <select class="sbe-select" id="sbe-mode">
          <option value="badges">仅勋章数据（名称/等级/XP/图片）</option>
          <option value="cards">卡牌 + 勋章</option>
          <option value="full">全量数据（卡牌/勋章/表情/背景/贴纸）</option>
        </select>
        <div class="sbe-row">
          <button class="sbe-btn sbe-btn-success" id="sbe-btn-start" disabled>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>
            开始抓取
          </button>
          <button class="sbe-btn sbe-btn-warning" id="sbe-btn-pause" disabled>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>
            暂停
          </button>
          <button class="sbe-btn sbe-btn-danger" id="sbe-btn-cancel" disabled>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            取消
          </button>
        </div>
        <div class="sbe-row">
          <label style="display:flex;align-items:center;gap:6px;font-size:11px;color:#8f98a0;cursor:pointer;width:100%">
            <input type="checkbox" id="sbe-fetch-filtered" style="cursor:pointer">
            仅抓取搜索筛选后的游戏
          </label>
        </div>
        <div class="sbe-log" id="sbe-log"></div>
      </div>

      <!-- ===== 导出标签页 ===== -->
      <div class="sbe-tab-content" data-content="export">
        <div class="sbe-export-section">
          <div class="sbe-export-section-title">详情数据导出（需先抓取）</div>
          <div class="sbe-row">
            <button class="sbe-btn sbe-btn-primary" id="sbe-export-json" disabled>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
              导出 JSON
            </button>
            <button class="sbe-btn sbe-btn-primary" id="sbe-export-csv" disabled>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/></svg>
              导出 CSV
            </button>
          </div>
          <div class="sbe-export-info">含勋章/卡牌/表情/背景等详情数据，含最大等级字段</div>
        </div>
        <div class="sbe-export-section">
          <div class="sbe-export-section-title">游戏清单导出（无需抓取，直接导出）</div>
          <div class="sbe-row">
            <button class="sbe-btn sbe-btn-cyan" id="sbe-export-list-json" disabled>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
              清单 JSON
            </button>
            <button class="sbe-btn sbe-btn-cyan" id="sbe-export-list-csv" disabled>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/></svg>
              清单 CSV
            </button>
            <button class="sbe-btn sbe-btn-purple" id="sbe-export-list-slim" disabled>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              精简 JSON
            </button>
          </div>
          <div class="sbe-export-info">仅 appid/名称/最大等级，体积小，可用于其他工具</div>
        </div>
        <div class="sbe-stats" style="grid-template-columns:repeat(2,1fr)">
          <div class="sbe-stat sbe-stat--accent"><div class="sbe-stat-val" id="sbe-export-games">0</div><div class="sbe-stat-lbl">已收集游戏</div></div>
          <div class="sbe-stat sbe-stat--success"><div class="sbe-stat-val" id="sbe-export-results">0</div><div class="sbe-stat-lbl">已抓取详情</div></div>
        </div>
      </div>
    `;
    document.body.appendChild(panel);

    // 事件绑定
    $('#sbe-collapse').onclick = () => {
      panel.classList.toggle('collapsed');
      $('#sbe-collapse').textContent = panel.classList.contains('collapsed') ? '+' : '−';
    };

    // 标签页切换
    panel.querySelectorAll('.sbe-tab').forEach((tab) => {
      tab.onclick = () => switchTab(tab.dataset.tab);
    });

    $('#sbe-btn-api').onclick = collectViaAPI;
    $('#sbe-btn-list').onclick = collectGameList;
    $('#sbe-search').oninput = () => renderGameList();
    $('#sbe-btn-start').onclick = startFetch;
    $('#sbe-btn-pause').onclick = togglePause;
    $('#sbe-btn-cancel').onclick = cancelFetch;
    $('#sbe-fetch-filtered').onchange = (e) => { state.fetchOnlyFiltered = e.target.checked; };
    $('#sbe-export-json').onclick = () => exportJSON();
    $('#sbe-export-csv').onclick = () => exportCSV();
    $('#sbe-export-list-json').onclick = () => exportGameListJSON();
    $('#sbe-export-list-csv').onclick = () => exportGameListCSV();
    $('#sbe-export-list-slim').onclick = () => exportSlimJSON();

    // 初始更新导出按钮状态
    updateExportButtons();
  }

  // ═══════════════════════════════════════
  //  v1.0.1: 标签页切换
  // ═══════════════════════════════════════
  function switchTab(tabName) {
    state.activeTab = tabName;
    const panel = document.getElementById('sbe-panel');
    if (!panel) return;
    panel.querySelectorAll('.sbe-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.tab === tabName);
    });
    panel.querySelectorAll('.sbe-tab-content').forEach((c) => {
      c.classList.toggle('active', c.dataset.content === tabName);
    });
    // 切换到收集标签时刷新列表
    if (tabName === 'collect') renderGameList();
    // 切换到导出标签时更新按钮状态
    if (tabName === 'export') updateExportButtons();
  }

  function updateExportButtons() {
    const hasGames = state.games.length > 0;
    const hasResults = state.results.length > 0;
    const listJsonBtn = document.getElementById('sbe-export-list-json');
    const listCsvBtn = document.getElementById('sbe-export-list-csv');
    const slimBtn = document.getElementById('sbe-export-list-slim');
    if (listJsonBtn) listJsonBtn.disabled = !hasGames;
    if (listCsvBtn) listCsvBtn.disabled = !hasGames;
    if (slimBtn) slimBtn.disabled = !hasGames;
    const gamesEl = document.getElementById('sbe-export-games');
    if (gamesEl) gamesEl.textContent = state.games.length;
    const resultsEl = document.getElementById('sbe-export-results');
    if (resultsEl) resultsEl.textContent = state.results.length;
    // 更新收集标签的统计
    const fetchedEl = document.getElementById('sbe-game-fetched');
    if (fetchedEl) fetchedEl.textContent = state.results.length;
    const maxLvlEl = document.getElementById('sbe-game-with-maxlvl');
    if (maxLvlEl) maxLvlEl.textContent = state.games.filter((g) => g.maxLevel > 0).length;
    // 更新标签角标
    const collectBadge = document.getElementById('sbe-tab-badge-collect');
    if (collectBadge) {
      if (state.games.length > 0) {
        collectBadge.textContent = state.games.length;
        collectBadge.style.display = '';
      } else {
        collectBadge.style.display = 'none';
      }
    }
  }

  // ═══════════════════════════════════════
  //  v1.0.1: API 快速收集（来自 nolddor/steam-badges-db 的发现）
  //  数据源: https://www.steamcardexchange.net/api/request.php?GetInventory
  //  返回格式: { data: [ [[appid, name], ..., [size]], ... ] }
  // ═══════════════════════════════════════

  function fetchCardDatabaseAPI() {
    return new Promise((resolve, reject) => {
      // 检查本地缓存
      const cached = GM_getValue(API_CACHE_KEY, null);
      if (cached && cached.timestamp && (Date.now() - cached.timestamp < API_CACHE_TTL)) {
        log(`📦 使用 API 缓存（${Object.keys(cached.data).length} 款游戏，${new Date(cached.timestamp).toLocaleString()}）`);
        resolve(cached.data);
        return;
      }

      log('🌐 正在从 SteamCardExchange API 获取全部卡牌游戏数据库...');
      GM_xmlhttpRequest({
        method: 'GET',
        url: API_URL,
        timeout: 30000,
        onload: (resp) => {
          try {
            const json = JSON.parse(resp.responseText);
            if (!json || !json.data || !Array.isArray(json.data)) {
              throw new Error('API 返回数据格式异常');
            }

            const db = {};
            let count = 0;
            // data[i] = [[appid, name], ..., [size]]
            // current[0] = [appid, name], current[3] = [size]
            json.data.forEach((current) => {
              if (!current || !current[0] || !current[3]) return;
              const appId = String(current[0][0]);
              const name = current[0][1] || '';
              const size = current[3][0] || 0;
              if (appId && size) {
                db[appId] = { name, size, maxLevel: size };
                count++;
              }
            });

            log(`✅ API 获取成功: ${count} 款游戏`);
            // 缓存到本地
            GM_setValue(API_CACHE_KEY, { timestamp: Date.now(), data: db });
            resolve(db);
          } catch (e) {
            reject(new Error('API 解析失败: ' + e.message));
          }
        },
        onerror: () => reject(new Error('网络请求失败')),
        ontimeout: () => reject(new Error('请求超时（30秒）')),
      });
    });
  }

  async function collectViaAPI() {
    if (state.apiLoading) return;
    state.apiLoading = true;

    const btn = document.getElementById('sbe-btn-api');
    if (btn) { btn.disabled = true; btn.textContent = '加载中...'; }

    try {
      state.apiGames = await fetchCardDatabaseAPI();
      state.apiLoaded = true;

      // 合并到 games 列表（保留已有的抓取结果）
      const existingMap = {};
      state.games.forEach((g) => { existingMap[g.appid] = g; });

      state.games = [];
      for (const appId in state.apiGames) {
        const info = state.apiGames[appId];
        const existing = existingMap[appId];
        state.games.push({
          appid: parseInt(appId, 10),
          name: info.name,
          cardsInSet: existing ? existing.cardsInSet : 0,
          price: existing ? existing.price : '0',
          maxLevel: info.size,
          source: existing && existing._fetched ? 'fetched' : 'api',
          _fetched: existing ? existing._fetched : false,
        });
      }

      // 按 appid 排序
      state.games.sort((a, b) => a.appid - b.appid);

      state.total = state.games.length;
      state.filteredGames = state.games.slice();

      updateProgress();
      renderGameList();
      log(`✅ API 收集完成: ${state.total} 款游戏（含最大等级信息）`);

      const startBtn = document.getElementById('sbe-btn-start');
      if (startBtn) startBtn.disabled = false;

      // 切换到抓取标签
      switchTab('fetch');
    } catch (e) {
      log(`❌ API 收集失败: ${e.message}`);
    } finally {
      state.apiLoading = false;
      if (btn) { btn.disabled = false; btn.textContent = 'API 收集'; }
    }
  }

  /**
   * 获取某游戏的最大徽章等级
   */
  function getMaxLevel(appId) {
    const key = String(appId);
    if (state.apiGames[key]) return state.apiGames[key].size;
    // 从已收集的游戏中查找
    const game = state.games.find((g) => g.appid === appId);
    return game && game.maxLevel ? game.maxLevel : 0;
  }

  // ═══════════════════════════════════════
  //  v1.0.1: 游戏列表渲染与搜索
  // ═══════════════════════════════════════

  function renderGameList() {
    const listEl = document.getElementById('sbe-game-list');
    if (!listEl) return;

    const searchTerm = (document.getElementById('sbe-search')?.value || '').toLowerCase().trim();
    const games = searchTerm
      ? state.games.filter((g) =>
          g.name.toLowerCase().includes(searchTerm) || String(g.appid).includes(searchTerm)
        )
      : state.games;

    state.filteredGames = games;

    if (games.length === 0) {
      listEl.innerHTML = '<div class="sbe-game-list-empty">暂无游戏数据，请先收集</div>';
      const countEl = document.getElementById('sbe-game-count');
      if (countEl) countEl.textContent = '0';
      return;
    }

    // 只显示前 200 条（性能考虑）
    const displayCount = Math.min(games.length, 200);
    const showing = games.slice(0, displayCount);

    listEl.innerHTML = showing.map((g, i) => {
      const maxLvl = g.maxLevel || getMaxLevel(g.appid);
      const sourceClass = g._fetched ? 'sbe-game-source--fetched' :
                          g.source === 'api' ? 'sbe-game-source--api' : 'sbe-game-source--page';
      const sourceText = g._fetched ? '已抓取' : g.source === 'api' ? 'API' : '页面';
      return `<div class="sbe-game-item">
        <div class="sbe-game-num">${i + 1}</div>
        <div class="sbe-game-name" title="${escHtml(g.name)} (AppID: ${g.appid})">${escHtml(g.name)}</div>
        <div class="sbe-game-maxlvl">${maxLvl > 0 ? 'Max Lv.' + maxLvl : '-'}</div>
        <div class="sbe-game-source ${sourceClass}">${sourceText}</div>
      </div>`;
    }).join('') + (games.length > displayCount
      ? `<div class="sbe-game-list-empty">... 还有 ${games.length - displayCount} 款游戏未显示，请搜索</div>`
      : '');

    const countEl = document.getElementById('sbe-game-count');
    if (countEl) countEl.textContent = String(games.length);
  }

  // ═══════════════════════════════════════
  //  从当前页面收集游戏列表（HTML 表格方式）
  // ═══════════════════════════════════════
  function collectGameList() {
    state.games = [];
    state.results = [];
    state.done = 0;
    state.fail = 0;

    const rows = $$('table tbody tr');
    if (rows.length === 0) {
      log('❌ 未找到游戏列表。请先访问 badgeprices 页面并选择 "Show All"，或使用 API 收集。');
      return;
    }

    for (const row of rows) {
      const link = $('a[href*="gamepage-appid-"]', row);
      if (!link) continue;
      const href = link.getAttribute('href') || '';
      const match = href.match(/gamepage-appid-(\d+)/);
      if (!match) continue;
      const appid = parseInt(match[1], 10);
      const name = (link.textContent || '').trim();
      const cells = $$('td', row);
      const cardsInSet = cells[1] ? parseInt(cells[1].textContent, 10) || 0 : 0;
      const price = cells[2] ? cells[2].textContent.replace(/[\$,\s]/g, '') : '0';
      const maxLevel = getMaxLevel(appid);
      state.games.push({ appid, name, cardsInSet, price, maxLevel, source: 'page', _fetched: false });
    }

    state.total = state.games.length;
    state.filteredGames = state.games.slice();

    log(`✅ 已从页面收集 ${state.total} 款游戏${state.apiLoaded ? '（含最大等级）' : ''}`);
    renderGameList();

    const startBtn = document.getElementById('sbe-btn-start');
    if (startBtn) startBtn.disabled = false;
    updateProgress();
  }

  // ═══════════════════════════════════════
  //  并发控制抓取
  // ═══════════════════════════════════════
  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  async function fetchPage(url) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        timeout: 15000,
        onload: (resp) => {
          if (resp.status >= 200 && resp.status < 400) {
            resolve(resp.responseText);
          } else {
            reject(new Error(`HTTP ${resp.status}`));
          }
        },
        onerror: () => reject(new Error('Network error')),
        ontimeout: () => reject(new Error('Timeout')),
      });
    });
  }

  function parseStringToDOM(html) {
    const parser = new DOMParser();
    return parser.parseFromString(html, 'text/html');
  }

  // 解析单个游戏页面
  function parseGamePage(html, gameInfo) {
    const doc = parseStringToDOM(html);
    const data = {
      appid: gameInfo.appid,
      name: gameInfo.name,
      cardsInSet: gameInfo.cardsInSet,
      setPrice: gameInfo.price,
      url: `${BASE}?gamepage-appid-${gameInfo.appid}`,
      badges: [],
      foilBadge: null,
      cards: [],
      foilCards: [],
      emoticons: [],
      backgrounds: [],
      animatedStickers: [],
      avatarFrames: [],
      boosterPackPrice: null,
    };

    // ─── 普通勋章 ───
    const badgeSection = doc.querySelector('#series-1-badges');
    if (badgeSection) {
      const items = badgeSection.querySelectorAll('.badge-title');
      items.forEach(item => {
        const name = (item.textContent || '').trim();
        const img = item.querySelector('img');
        const levelMatch = (item.parentElement?.textContent || '').match(/Level\s*(\d+)/);
        const xpMatch = (item.parentElement?.textContent || '').match(/XP:\s*(\d+)/);
        data.badges.push({
          name,
          level: levelMatch ? parseInt(levelMatch[1], 10) : 0,
          xp: xpMatch ? parseInt(xpMatch[1], 10) : 0,
          imageUrl: img ? (img.getAttribute('src') || '') : '',
        });
      });
    }

    // ─── 闪光勋章 ───
    const foilSection = doc.querySelector('#series-1-foilbadges');
    if (foilSection) {
      const foilItem = foilSection.querySelector('.badge-title');
      if (foilItem) {
        const img = foilItem.querySelector('img');
        const xpMatch = (foilSection.textContent || '').match(/XP:\s*(\d+)/);
        data.foilBadge = {
          name: (foilItem.textContent || '').trim(),
          xp: xpMatch ? parseInt(xpMatch[1], 10) : 0,
          imageUrl: img ? (img.getAttribute('src') || '') : '',
        };
      }
    }

    // ─── 卡牌 ───
    const cardSection = doc.querySelector('#series-1-cards');
    if (cardSection) {
      const cardItems = cardSection.querySelectorAll('.card-drop');
      cardItems.forEach(item => {
        const nameEl = item.querySelector('.card-name');
        const priceEl = item.querySelector('a[href*="market/listings"]');
        const img = item.querySelector('img');
        data.cards.push({
          name: nameEl ? (nameEl.textContent || '').trim() : '',
          price: priceEl ? (priceEl.textContent || '').replace(/[\$,\s]/g, '') : '',
          imageUrl: img ? (img.getAttribute('src') || '') : '',
        });
      });
    }

    // ─── 闪光卡牌 ───
    const foilCardSection = doc.querySelector('#series-1-foilcards');
    if (foilCardSection) {
      const foilCardItems = foilCardSection.querySelectorAll('.card-drop');
      foilCardItems.forEach(item => {
        const nameEl = item.querySelector('.card-name');
        const priceEl = item.querySelector('a[href*="market/listings"]');
        const img = item.querySelector('img');
        data.foilCards.push({
          name: nameEl ? (nameEl.textContent || '').trim() : '',
          price: priceEl ? (priceEl.textContent || '').replace(/[\$,\s]/g, '') : '',
          imageUrl: img ? (img.getAttribute('src') || '') : '',
        });
      });
    }

    // ─── 补充包 ───
    const boosterSection = doc.querySelector('#series-1-booster');
    if (boosterSection) {
      const priceEl = boosterSection.querySelector('a[href*="market/listings"]');
      if (priceEl) {
        data.boosterPackPrice = (priceEl.textContent || '').replace(/[\$,\s]/g, '');
      }
    }

    // 仅 full 模式才解析以下内容
    if (state.mode === 'full') {
      // ─── 表情 ───
      const emoteSection = doc.querySelector('#series-1-emoticons');
      if (emoteSection) {
        const emoteItems = emoteSection.querySelectorAll('.market-card');
        emoteItems.forEach(item => {
          const nameEl = item.querySelector('.market-name');
          const rarityEl = item.querySelector('.market rarity');
          const priceEl = item.querySelector('a[href*="market/listings"]');
          const img = item.querySelector('img');
          data.emoticons.push({
            name: nameEl ? (nameEl.textContent || '').trim() : '',
            rarity: rarityEl ? (rarityEl.textContent || '').trim() : '',
            price: priceEl ? (priceEl.textContent || '').replace(/[\$,\s]/g, '') : '',
            imageUrl: img ? (img.getAttribute('src') || '') : '',
          });
        });
      }

      // ─── 背景 ───
      const bgSection = doc.querySelector('#series-1-backgrounds');
      if (bgSection) {
        const bgItems = bgSection.querySelectorAll('.market-card');
        bgItems.forEach(item => {
          const nameEl = item.querySelector('.market-name');
          const rarityEl = item.querySelector('.market rarity');
          const priceEl = item.querySelector('a[href*="market/listings"]');
          const img = item.querySelector('img');
          data.backgrounds.push({
            name: nameEl ? (nameEl.textContent || '').trim() : '',
            rarity: rarityEl ? (rarityEl.textContent || '').trim() : '',
            price: priceEl ? (priceEl.textContent || '').replace(/[\$,\s]/g, '') : '',
            imageUrl: img ? (img.getAttribute('src') || '') : '',
          });
        });
      }

      // ─── 动画贴纸 ───
      const stickerSection = doc.querySelector('#series-1-animatedstickers');
      if (stickerSection) {
        const stickerItems = stickerSection.querySelectorAll('.market-card');
        stickerItems.forEach(item => {
          const nameEl = item.querySelector('.market-name');
          const rarityEl = item.querySelector('.market rarity');
          const priceEl = item.querySelector('a[href*="market/listings"]');
          const img = item.querySelector('img');
          data.animatedStickers.push({
            name: nameEl ? (nameEl.textContent || '').trim() : '',
            rarity: rarityEl ? (rarityEl.textContent || '').trim() : '',
            price: priceEl ? (priceEl.textContent || '').replace(/[\$,\s]/g, '') : '',
            imageUrl: img ? (img.getAttribute('src') || '') : '',
          });
        });
      }
    }

    return data;
  }

  async function startFetch() {
    if (state.games.length === 0) {
      log('❌ 请先收集游戏列表');
      return;
    }

    state.running = true;
    state.paused = false;
    state.cancelled = false;
    state.done = 0;
    state.fail = 0;
    state.results = [];
    state.startTime = Date.now();
    state.mode = ($('#sbe-mode')?.value || 'badges');

    // v1.0.1: 选择性抓取
    const gamesToFetch = state.fetchOnlyFiltered && state.filteredGames.length > 0
      ? state.filteredGames
      : state.games;
    state.total = gamesToFetch.length;

    setButtons(true);
    log(`🚀 开始抓取 ${state.total} 款游戏 (${state.mode} 模式${state.fetchOnlyFiltered ? '，仅筛选' : ''})...`);

    // 并发队列
    const queue = [...gamesToFetch];
    const workers = Array.from({ length: CONCURRENCY }, () => worker(queue));

    await Promise.all(workers);

    state.running = false;
    setButtons(false);

    if (state.cancelled) {
      log('⏹ 已取消');
    } else {
      log(`✅ 抓取完成！成功 ${state.done - state.fail}，失败 ${state.fail}，耗时 ${((Date.now() - state.startTime) / 1000).toFixed(1)}s`);
      updateExportButtons();
      renderGameList();
      // 自动切换到导出标签
      switchTab('export');
    }
  }

  async function worker(queue) {
    while (queue.length > 0 && !state.cancelled) {
      if (state.paused) {
        await sleep(500);
        continue;
      }

      const game = queue.shift();
      if (!game) break;

      try {
        const url = `${BASE}?gamepage-appid-${game.appid}`;
        const html = await fetchPage(url);
        const data = parseGamePage(html, game);
        // v1.0.1: 补充 maxLevel
        data.maxLevel = game.maxLevel || getMaxLevel(game.appid);
        state.results.push(data);
        // 标记游戏为已抓取
        game._fetched = true;
        game.source = 'fetched';
        state.done++;

        if (state.done % 50 === 0 || state.done === state.total) {
          log(`✅ [${state.done}/${state.total}] ${game.name} (${game.appid}) - ${data.badges.length} 勋章, Max Lv.${data.maxLevel}`);
        }
      } catch (err) {
        state.fail++;
        state.done++;
        if (state.fail <= 5) {
          log(`❌ [${state.done}/${state.total}] ${game.name} (${game.appid}) - ${err.message}`);
        }
      }

      updateProgress();
      await sleep(DELAY_MS);
    }
  }

  function togglePause() {
    state.paused = !state.paused;
    const btn = document.getElementById('sbe-btn-pause');
    if (btn) {
      btn.innerHTML = state.paused
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg> 继续'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg> 暂停';
    }
    log(state.paused ? '已暂停' : '已继续');
  }

  function cancelFetch() {
    state.cancelled = true;
    state.paused = false;
    log('⏹ 正在取消...');
  }

  // ═══════════════════════════════════════
  //  导出
  // ═══════════════════════════════════════
  function exportJSON() {
    if (state.results.length === 0) { log('❌ 无数据可导出'); return; }

    const json = JSON.stringify({
      exportDate: new Date().toISOString(),
      scriptVersion: SCRIPT_VERSION,
      apiSource: state.apiLoaded ? 'SteamCardExchange GetInventory API' : 'page',
      mode: state.mode,
      totalGames: state.results.length,
      hasMaxLevel: state.apiLoaded,
      games: state.results,
    }, null, 2);

    downloadFile(json, `steam-badges-${state.mode}-${dateStr()}.json`, 'application/json');
    log(`✅ 已导出 JSON (${formatSize(json.length)}) - ${state.results.length} 款游戏`);
  }

  function exportCSV() {
    if (state.results.length === 0) { log('❌ 无数据可导出'); return; }

    const lines = [];
    // 表头（v1.0.1: 新增最大等级列）
    lines.push(['AppID', 'Game Name', 'Max Level', 'Cards in Set', 'Set Price ($)', 'Badge Count',
      'Badge Level 1', 'Badge Level 1 XP', 'Badge Level 5 XP',
      'Foil Badge', 'Booster Pack Price ($)',
      'Emoticons', 'Backgrounds', 'Stickers'].join(','));

    for (const g of state.results) {
      const b1 = g.badges.find((b) => b.level === 1);
      const b5 = g.badges.find((b) => b.level === 5);
      lines.push([
        g.appid,
        csvEscape(g.name),
        g.maxLevel || getMaxLevel(g.appid),
        g.cardsInSet,
        g.setPrice,
        g.badges.length,
        csvEscape(b1?.name || ''),
        b1?.xp || 0,
        b5?.xp || 0,
        csvEscape(g.foilBadge?.name || ''),
        g.boosterPackPrice || '',
        g.emoticons.length,
        g.backgrounds.length,
        g.animatedStickers.length,
      ].join(','));
    }

    const csv = '\uFEFF' + lines.join('\n');
    downloadFile(csv, `steam-badges-${state.mode}-${dateStr()}.csv`, 'text/csv;charset=utf-8');
    log(`✅ 已导出 CSV (${formatSize(csv.length)}) - ${state.results.length} 款游戏`);
  }

  // ═══════════════════════════════════════
  //  v1.0.1: 游戏清单导出（无需抓取详情）
  // ═══════════════════════════════════════

  function exportGameListJSON() {
    if (state.games.length === 0) { log('❌ 无数据可导出'); return; }

    const json = JSON.stringify({
      exportDate: new Date().toISOString(),
      scriptVersion: SCRIPT_VERSION,
      apiSource: state.apiLoaded ? 'SteamCardExchange GetInventory API' : 'page',
      totalGames: state.games.length,
      games: state.games.map((g) => ({
        appId: g.appid,
        name: g.name,
        maxLevel: g.maxLevel || getMaxLevel(g.appid),
        cardsInSet: g.cardsInSet,
        setPrice: g.price,
        source: g.source || (state.apiLoaded ? 'api' : 'page'),
        fetched: g._fetched || false,
      })),
    }, null, 2);

    downloadFile(json, `steam-card-games-list-${dateStr()}.json`, 'application/json');
    log(`✅ 已导出游戏清单 JSON (${formatSize(json.length)}) - ${state.games.length} 款游戏`);
  }

  function exportGameListCSV() {
    if (state.games.length === 0) { log('❌ 无数据可导出'); return; }

    const lines = ['AppID,Game Name,Max Level,Cards in Set,Set Price ($),Source,Fetched'];

    for (const g of state.games) {
      lines.push([
        g.appid,
        csvEscape(g.name),
        g.maxLevel || getMaxLevel(g.appid),
        g.cardsInSet,
        g.price,
        csvEscape(g.source || (state.apiLoaded ? 'api' : 'page')),
        g._fetched ? 'Yes' : 'No',
      ].join(','));
    }

    const csv = '\uFEFF' + lines.join('\n');
    downloadFile(csv, `steam-card-games-list-${dateStr()}.csv`, 'text/csv;charset=utf-8');
    log(`✅ 已导出游戏清单 CSV (${formatSize(csv.length)}) - ${state.games.length} 款游戏`);
  }

  /**
   * 精简 JSON 格式：仅 { appId: { name, maxLevel } }
   * 类似 nolddor/steam-badges-db 的 badges.slim.json 格式
   */
  function exportSlimJSON() {
    if (state.games.length === 0) { log('❌ 无数据可导出'); return; }

    const slim = {};
    for (const g of state.games) {
      const maxLvl = g.maxLevel || getMaxLevel(g.appid);
      slim[String(g.appid)] = { name: g.name, maxLevel: maxLvl };
    }

    const json = JSON.stringify(slim, null, 2);
    downloadFile(json, `steam-card-games-slim-${dateStr()}.json`, 'application/json');
    log(`✅ 已导出精简 JSON (${formatSize(json.length)}) - ${state.games.length} 款游戏`);
  }

  function csvEscape(s) {
    if (!s) return '';
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function downloadFile(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function dateStr() {
    const d = new Date();
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  }

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
  }

  // ═══════════════════════════════════════
  //  初始化
  // ═══════════════════════════════════════
  createPanel();
  log(`Steam Badge Exporter v${SCRIPT_VERSION} 已加载`);
  log('推荐使用"API 收集"快速获取全部卡牌游戏（含最大等级）');

})();
