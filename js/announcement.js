// announcement.js — 12/11 新制公告（全站 header 的公告鈕）
// 目前所有頁面都不自動跳出，點 header 公告鈕才打開；要恢復自動跳出，把 build-partials.mjs 該頁的 modal_autoshow 改成 true。
(function () {
    'use strict';

    // 2026/11/16 首頁改為新制，換新 key 讓看過舊公告的人再看一次
    const SEEN_KEY = 'shopee_fee_announcement_newhome_20261116_seen';

    // 新舊制計算機之間互跳時帶上目前的設定（兩版 query string 相容）
    function syncCarryQueryLinks() {
        document.querySelectorAll('a[data-carry-query]').forEach(a => {
            if (!a.dataset.baseHref) a.dataset.baseHref = a.getAttribute('href');
            a.href = a.dataset.baseHref + window.location.search;
        });
    }
    document.addEventListener('click', e => {
        if (e.target.closest && e.target.closest('a[data-carry-query]')) syncCarryQueryLinks();
    }, true);

    const modalEl = document.getElementById('feeUpdateModal');
    if (!modalEl || !window.UI) return;

    modalEl.addEventListener('ui:show', syncCarryQueryLinks);

    const btn = document.getElementById('announcementBtn');
    if (btn) btn.addEventListener('click', () => UI.modal.show(modalEl));

    if (modalEl.dataset.autoshow !== 'true') return;

    let seen = false;
    try { seen = localStorage.getItem(SEEN_KEY) === '1'; } catch (e) { /* storage blocked */ }
    // 使用者關閉過一次才記錄，之後不再自動跳出
    modalEl.addEventListener('ui:hidden', () => {
        try { localStorage.setItem(SEEN_KEY, '1'); } catch (e) { /* storage blocked */ }
    });
    if (!seen) UI.modal.show(modalEl);
})();
