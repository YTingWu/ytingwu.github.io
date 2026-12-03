// 我的賣場：資料層測試（不需安裝套件）。執行：node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const E = require(path.join(ROOT, 'js', 'fee-engine.js'));
const SD = require(path.join(ROOT, 'js', 'shop-data.js'));

const feeIndex = SD.buildFeeIndex(JSON.parse(fs.readFileSync(path.join(ROOT, 'fee-new.json'), 'utf8')));
const cats = JSON.parse(fs.readFileSync(path.join(ROOT, 'shopee-categories.json'), 'utf8')).categories;
const mkCtx = () => ({ state: SD.emptyState(), cats, feeIndex });

test('fee-engine：一般賣家方案一 $999 進價 $300 費率 8.5%', () => {
    const s = { seller: 'general', cost: 300, isCostInc: true, transRate: 8.5, paymentPct: 2.5, cashbackRate: 0, cashbackShort: false, preOrderRate: 0, taxSetting: '0', hasProdInv: false, hasFeeInv: false, frozen: false, first5: false };
    const r = E.computeScenario(999, s, false, false);
    assert.equal(r.transFee, 85);
    assert.equal(r.payFee, 25);
    assert.equal(r.shipFee, 65);
    assert.equal(r.profit, 524);
    assert.equal(E.computeScenario(999, s, true, false).transPct, 12.5); // 促銷檔期 +4%
});

test('分類對應：完全相同、套用上層、別名、控制字元', () => {
    assert.deepEqual(SD.matchFeePath('101391', cats, feeIndex), { path: ['愛好與收藏品', '收藏品', '運動周邊'], how: 'exact' });
    assert.deepEqual(SD.matchFeePath('100244', cats, feeIndex), { path: ['男生衣著', '上衣'], how: 'parent' });
    assert.equal(SD.matchFeePath('102070', cats, feeIndex).how, 'alias');
    assert.equal(SD.matchFeePath('102429', cats, feeIndex).path.join('/'), '汽機車百貨／交通用品/車外裝飾及性能配件/車貼');
    assert.ok(SD.matchFeePath('102525', cats, feeIndex), 'USB藍芽\\x08接收器 要能對到');
    assert.equal(SD.matchFeePath('999999999', cats, feeIndex), null);
});

test('分類對應：全部葉分類對不到的只剩少數', () => {
    const parents = new Set(Object.values(cats).map(c => String(c[0])));
    const leaves = Object.keys(cats).filter(id => !parents.has(id));
    const none = leaves.filter(id => !SD.matchFeePath(id, cats, feeIndex));
    assert.ok(leaves.length > 1900);
    assert.ok(none.length <= 2, `對不到：${none.join(',')}`);
});

// 模擬 parseShopeeXlsx 的輸出
function files(rows) {
    return [
        { type: 'sales', shopId: '123', fileName: 's.xlsx', rows: rows.map(r => ({ productId: r.pid, productName: r.name, variationId: r.vid, variationName: r.vname, price: r.price, stock: r.stock })) },
        { type: 'dts', shopId: '123', fileName: 'd.xlsx', rows: rows.map(r => ({ productId: r.pid, productName: r.name, variationId: r.vid, variationName: r.vname, categoryId: r.cat, categoryLabel: 'x', dts: r.dts })) },
    ];
}
const ROWS = [
    { pid: 'P1', name: '桌曆', vid: 'V1', vname: '球員', price: 999, stock: 4, cat: '101355', dts: '1' },
    { pid: 'P1', name: '桌曆', vid: 'V2', vname: 'PS', price: 999, stock: 4, cat: '101355', dts: '1' },
    { pid: 'P2', name: 'T恤', vid: 'V3', vname: 'L', price: 1050, stock: 0, cat: '100244', dts: '5' },
];

test('蝦皮匯入：新增、去重、保留自填欄位、缺席標示', () => {
    const ctx = mkCtx();
    const shop = SD.newShop('t');
    let plan = SD.planImport(shop, files(ROWS), ctx);
    assert.equal(plan.add.length, 2);
    SD.applyImportPlan(shop, plan, ctx, { salesFiles: [{ name: 's.xlsx', fileTime: null, b64: 'AA==' }] });
    assert.equal(shop.shopeeShopId, '123');
    assert.deepEqual(shop.salesFiles.map(f => f.b64), ['AA==']);
    assert.equal(shop.products.length, 2);
    assert.equal(shop.products[1].preorder, '3');
    assert.equal(SD.resolveRate(shop.products[0], 'general', ctx), 8.5);

    shop.products[0].cost = 300;
    shop.products[0].note = '備註';
    const ids = shop.products.map(p => p.id).join();
    plan = SD.planImport(shop, files(ROWS.slice(0, 2).map(r => ({ ...r, price: 1099 }))), ctx);
    assert.equal(plan.add.length, 0);
    assert.equal(plan.update.length, 1);
    assert.equal(plan.missing.length, 1);
    SD.applyImportPlan(shop, plan, ctx, {});
    assert.equal(shop.products.map(p => p.id).join(), ids);
    assert.equal(shop.products[0].cost, 300);
    assert.equal(shop.products[0].note, '備註');
    assert.equal(shop.products[0].variations[0].price, 1099);
    assert.equal(shop.products[1].missingInLastImport, true);
});

test('蝦皮匯入：只有一份檔案時不新增、不同賣場 ID 擋下或警告', () => {
    const ctx = mkCtx();
    const shop = SD.newShop('t');
    const [sales, dts] = files(ROWS);
    assert.equal(SD.planImport(shop, [sales], ctx).needOther.length, 2);
    assert.equal(SD.planImport(shop, [sales, { ...dts, shopId: '999' }], ctx).errors.length, 1);
    shop.shopeeShopId = '777';
    assert.equal(SD.planImport(shop, [sales, dts], ctx).warnings[0].code, 'shop-mismatch');
});

test('蝦皮拆檔：多份合併、重複規格取最新、不同賣場擋下、一份都沒漏', () => {
    const ctx = mkCtx();
    const shop = SD.newShop('t');
    const [s, d] = files(ROWS);
    // 「價格及庫存」拆成兩份（V3 只在第二份），「備貨天數」拆成三份
    const s1 = { ...s, fileName: 's1.xlsx', fileTime: 1000, rows: s.rows.slice(0, 2) };
    const s2 = { ...s, fileName: 's2.xlsx', fileTime: 2000, rows: s.rows.slice(2) };
    const ds = d.rows.map((r, i) => ({ ...d, fileName: `d${i}.xlsx`, rows: [r] }));
    let plan = SD.planImport(shop, [s1, ...ds, s2], ctx);
    assert.deepEqual(plan.errors, []);
    assert.equal(plan.add.length, 2);
    assert.equal(plan.sales.rows.length, 3);
    assert.equal(plan.dts.rows.length, 3);
    assert.equal(plan.sales.parts.length, 2);

    // 同一個規格出現在兩份：以檔名時間最新的為準（與選檔順序無關）；讀不到時間的當最舊
    const newer = { ...s, fileName: 'new.xlsx', fileTime: 3000, rows: [{ ...s.rows[0], price: 1500 }] };
    const noTime = { ...s, fileName: 'x.xlsx', fileTime: null, rows: [{ ...s.rows[0], price: 1 }] };
    plan = SD.planImport(shop, [newer, s1, noTime], ctx);
    assert.equal(plan.sales.rows.find(r => r.variationId === 'V1').price, 1500);
    assert.equal(plan.sales.rows.length, 2);
    // 同一份選了兩次：結果和一份相同
    assert.equal(SD.planImport(shop, [s1, s1], ctx).sales.rows.length, 2);

    // 任何一份來自不同蝦皮賣場：整批擋下，訊息列出檔名
    plan = SD.planImport(shop, [s1, { ...s2, shopId: '999' }, ...ds], ctx);
    assert.equal(plan.errors.length, 1);
    assert.ok(plan.errors[0].includes('s2.xlsx') && plan.errors[0].includes('999'));
});

test('蝦皮拆檔：原檔多份保存、資料時間取最舊、修改分配回各自原檔', () => {
    const ctx = mkCtx();
    const shop = SD.newShop('t');
    SD.applyImportPlan(shop, SD.planImport(shop, files(ROWS), ctx), ctx, {
        now: 9000,
        salesFiles: [{ name: 'a.xlsx', fileTime: 5000, b64: 'AA==' }, { name: 'b.xlsx', fileTime: 3000, b64: 'AQ==' }, { name: 'c.xlsx', fileTime: null, b64: 'Ag==' }],
    });
    assert.equal(shop.salesFiles.length, 3);
    assert.equal(SD.oldestSalesFile(shop).name, 'b.xlsx');
    assert.equal(SD.salesDataTime(shop), 3000); // c 沒有檔名時間 → 用匯入時間 9000，不是最舊
    assert.equal(SD.isStale(shop, 3000 + SD.STALE_MS + 1), true);
    assert.equal(SD.isStale(shop, 3000 + SD.STALE_MS), false);

    const [v1, v2] = shop.products[0].variations;
    const v3 = shop.products[1].variations[0];
    [v1, v2, v3].forEach(v => SD.setDraft(v, 'price', 1234));
    const changes = SD.pendingChanges(shop);
    // V1 在 0、1 兩份（取時間新的 0）；V2 只在 1；V3 不在任何一份
    const r = SD.assignChangesToFiles(changes, [
        { ids: new Set(['V1']), time: 5000 },
        { ids: new Set(['V1', 'V2']), time: 3000 },
        { ids: new Set(['X']), time: null },
    ]);
    assert.deepEqual(r.groups.map(g => [g.index, g.changes.map(c => c.v.shopeeVarId)]), [[0, ['V1']], [1, ['V2']]]);
    assert.deepEqual(r.skipped.map(c => c.v.shopeeVarId), ['V3']);
});

test('舊資料：單份 salesFile 轉成 salesFiles', () => {
    const old = { id: 's', name: 'x', settings: { hasProdInv: false }, products: [], salesFile: { name: 'a.xlsx', importedAt: 1, fileTime: 2, b64: 'AA==' } };
    const none = { id: 't', name: 'y', settings: { hasProdInv: false }, products: [], salesFile: null };
    SD.migrateShops([old, none]);
    assert.deepEqual(old.salesFiles, [{ name: 'a.xlsx', importedAt: 1, fileTime: 2, b64: 'AA==' }]);
    assert.equal('salesFile' in old, false);
    assert.deepEqual(none.salesFiles, []);
    assert.equal(SD.salesDataTime(old), 2);
    assert.equal(SD.salesDataTime(none), null);
});

test('調價草稿：待匯出、檢查規則、匯出後重匯比對', () => {
    const ctx = mkCtx();
    const shop = SD.newShop('t');
    SD.applyImportPlan(shop, SD.planImport(shop, files(ROWS), ctx), ctx, {});
    const [v1, v2] = shop.products[0].variations;
    SD.setDraft(v1, 'price', 1200);
    SD.setDraft(v2, 'stock', 9);
    assert.equal(SD.pendingChanges(shop).length, 2);
    assert.deepEqual(SD.validateChanges(shop, SD.pendingChanges(shop)), []);
    SD.setDraft(v1, 'price', 999); // 改回原價 → 價格草稿清除
    assert.equal(v1.draft, null);

    SD.setDraft(v1, 'price', 6000);
    const probs = SD.validateChanges(shop, SD.pendingChanges(shop)).map(p => p.text);
    assert.ok(probs.some(t => t.includes('5 倍')));
    SD.setDraft(v1, 'price', 1200);

    SD.markExported(SD.pendingChanges(shop));
    assert.equal(SD.pendingChanges(shop).length, 0);
    // 蝦皮已生效（v1 1200），v2 庫存沒生效
    const rows = ROWS.map(r => (r.vid === 'V1' ? { ...r, price: 1200 } : r));
    const plan = SD.planImport(shop, [files(rows)[0]], ctx);
    assert.equal(plan.exportedMatched.length, 1);
    assert.equal(plan.exportedMismatched.length, 1);
    SD.applyImportPlan(shop, plan, ctx, {});
    assert.equal(v1.draft, null);
    assert.equal(v2.draft.status, 'pending');
});

test('快速計算 query：加入賣場與「在快速計算開啟」', () => {
    const q = new URLSearchParams('mode=profit&shipping=ship2&seller=mall&cost=300&costTax=exc&sell=999&fee=8.5&preorder=2&cashback=1.5&cashbackTerm=short&tax=5&hasProdInv=1&hasFeeInv=1&frozen=1&installment=6');
    const st = SD.settingsFromQuery(q);
    assert.deepEqual([st.seller, st.shipPlan, st.cashback, st.cashbackTerm, st.tax, st.hasProdInv, st.hasFeeInv, st.installment], ['mall', 'ship2', '1.5', 'short', '5', true, true, undefined]);
    assert.equal(SD.engineSettings(SD.newShop('t', st), SD.newProduct(), 0, 0).paymentPct, 2.5); // 分期不帶進賣場
    const p = SD.productFromQuery(q, 'x');
    assert.deepEqual([p.cost, p.costTax, p.preorder, p.hasProdInv, p.frozen, p.fee.manualRate, p.variations[0].price], [300, 'exc', '2', null, true, 8.5, 999]);
    const shop = SD.newShop('t', st);
    const back = new URLSearchParams(SD.quickCalcQuery(shop, p, p.variations[0], mkCtx()));
    for (const k of ['shipping', 'seller', 'cost', 'costTax', 'sell', 'fee', 'preorder', 'cashback', 'cashbackTerm', 'tax', 'hasProdInv', 'hasFeeInv', 'frozen']) {
        assert.equal(back.get(k), q.get(k), k);
    }
    assert.equal(back.get('installment'), null);
    assert.deepEqual(SD.settingsDiff(st, SD.DEFAULT_SETTINGS).map(d => d.key).sort(), ['cashback', 'cashbackTerm', 'hasProdInv', 'hasFeeInv', 'seller', 'shipPlan', 'tax'].sort());
});

test('商品進項發票：賣場預設＋商品單獨設定，舊資料轉移', () => {
    const old = (flags) => ({ version: 1, activeShopId: 's', catOverrides: {}, shops: [{ id: 's', settings: { ...SD.DEFAULT_SETTINGS, hasProdInv: undefined }, products: flags.map(f => ({ ...SD.newProduct(), hasProdInv: f })) }] });
    const load = (st) => SD.loadState({ getItem: () => JSON.stringify(st) });
    const a = load(old([false, true]));
    assert.equal(a.shops[0].settings.hasProdInv, false);
    assert.deepEqual(a.shops[0].products.map(p => p.hasProdInv), [null, true]);
    // 已轉移過的資料不再動（商品明確設「無」要保留）
    const b = load({ ...a, shops: [{ ...a.shops[0], settings: { ...a.shops[0].settings, hasProdInv: true }, products: [{ ...SD.newProduct(), hasProdInv: false }] }] });
    assert.equal(b.shops[0].products[0].hasProdInv, false);

    const shop = SD.newShop('t', { tax: '5', hasProdInv: true });
    const p = SD.newProduct();
    assert.equal(p.hasProdInv, null);
    assert.equal(SD.engineSettings(shop, p, 300, 8.5).hasProdInv, true);   // 跟隨賣場
    p.hasProdInv = false;
    assert.equal(SD.engineSettings(shop, p, 300, 8.5).hasProdInv, false);  // 商品覆寫
    assert.equal(new URLSearchParams(SD.quickCalcQuery(shop, p, p.variations[0], mkCtx())).get('hasProdInv'), null);
    p.hasProdInv = null; shop.settings.hasProdInv = false;
    assert.equal(SD.engineSettings(shop, p, 300, 8.5).hasProdInv, false);
});

test('進價：蝦皮商品只看規格進價，自建商品只看商品進價', () => {
    const own = SD.newProduct({ cost: 100 });
    own.variations[0].cost = 999; // 自建商品沒有規格進價的介面，殘留值不採用
    assert.equal(SD.variationCost(own, own.variations[0]), 100);
    const sp = SD.newProduct({ shopeeItemId: '1', cost: 100 });
    assert.equal(SD.variationCost(sp, sp.variations[0]), null); // 不沿用商品進價
    sp.variations[0].cost = 80;
    assert.equal(SD.variationCost(sp, sp.variations[0]), 80);
});

test('規格摘要、刪除規格、一鍵清除', () => {
    const ctx = mkCtx();
    const shop = SD.newShop('t');
    const own = SD.newProduct({ name: 'own', cost: 100, fee: { mode: 'manual', manualRate: 6 } });
    own.variations[0].price = 300;
    const sp = SD.newProduct({ name: 'sp', shopeeItemId: '9', fee: { mode: 'manual', manualRate: 6 } });
    sp.variations = [
        { id: 'a', shopeeVarId: 'A', name: 'A', price: 100, stock: 1, cost: 200, draft: null }, // 虧本
        { id: 'b', shopeeVarId: 'B', name: 'B', price: 500, stock: 1, cost: 100, draft: null },
        { id: 'c', shopeeVarId: 'C', name: 'C', price: 500, stock: 1, cost: null, draft: null }, // 待補進價
    ];
    shop.products = [own, sp];
    shop.shopeeShopId = '123';
    shop.salesFiles = [{ b64: 'AA==' }];
    const sum = SD.variationSummary(shop, [sp], ctx);
    assert.deepEqual([sum.products, sum.variations, sum.loss, sum.incomplete], [1, 3, 1, 1]);
    assert.equal(SD.variationSummary(shop, [own], ctx).variations, 1);

    assert.deepEqual(SD.deleteVariations(shop, ['a']), { variations: 1, products: 0 });
    assert.deepEqual(sp.variations.map(v => v.id), ['b', 'c']);
    assert.deepEqual(SD.deleteVariations(shop, ['b', 'c']), { variations: 2, products: 1 });
    assert.deepEqual(shop.products.map(p => p.name), ['own']);

    shop.products.push(sp);
    assert.equal(SD.clearShopee(shop), 1);
    assert.deepEqual(shop.products.map(p => p.name), ['own']);
    assert.deepEqual([shop.salesFiles, shop.shopeeShopId], [[], null]);
});

test('快速計算已存設定搬進賣場：只搬新制、沒有賣場就建、存檔失敗不動', () => {
    const mem = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), _m: m }; };
    const cfgs = [
        { id: 2, title: 'B', rates: 'new', data: { seller: 'mall', tax: '5', cost: '200', sell: '500', fee: '7.5' }, summary: '' },
        { id: 1, title: '舊', rates: 'current', data: { cost: '100', sell: '300', fee: '6' }, summary: '' },
        { id: 0, title: 'A', rates: 'new', data: { cost: '50', sell: '199', fee: '6' }, summary: '' },
    ];
    const st = mem();
    st.setItem(SD.QUICK_KEY, JSON.stringify(cfgs));
    const r = SD.migrateQuickConfigsInStorage(st);
    assert.equal(r.moved, 2);
    const state = SD.loadState(st);
    assert.equal(state.shops.length, 1);
    assert.equal(state.shops[0].settings.seller, 'mall'); // 用第一筆的設定建賣場
    assert.deepEqual(state.shops[0].products.map(p => [p.name, p.cost, p.variations[0].price, p.fee.manualRate, p.fee.needsReview]), [['B', 200, 500, 7.5, false], ['A', 50, 199, 6, false]]);
    assert.deepEqual(JSON.parse(st.getItem(SD.QUICK_KEY)).map(c => c.title), ['舊']);
    assert.equal(SD.migrateQuickConfigsInStorage(st).moved, 0); // 再跑一次不重複

    // 已有賣場：放第一個，加在原有商品前面
    const st2 = mem();
    const s0 = SD.newShop('原本'); s0.products.push(SD.newProduct({ name: '舊商品' }));
    const e = SD.emptyState(); e.shops.push(SD.newShop('第一')); e.shops[0].products.push(SD.newProduct({ name: 'x' })); e.shops.push(s0);
    SD.saveState(st2, e);
    st2.setItem(SD.QUICK_KEY, JSON.stringify(cfgs));
    SD.migrateQuickConfigsInStorage(st2);
    assert.deepEqual(SD.loadState(st2).shops[0].products.map(p => p.name), ['B', 'A', 'x']);

    // 存檔失敗：清單不變
    const st3 = mem();
    st3.setItem(SD.QUICK_KEY, JSON.stringify(cfgs));
    const orig = st3.setItem;
    st3.setItem = (k, v) => { if (k === SD.STORAGE_KEY) throw new Error('quota'); orig(k, v); };
    assert.equal(SD.migrateQuickConfigsInStorage(st3).moved, 0);
    assert.equal(JSON.parse(st3.getItem(SD.QUICK_KEY)).length, 3);
});

test('搬遷防呆：備份、壞資料、欄位缺漏、另一分頁已搬', () => {
    const mem = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
    const cfgs = [{ id: 1, title: 5, rates: 'new', data: { cost: '50', sell: '199', fee: '6' } }];

    // 備份：搬走的原始設定留一份
    const a = mem();
    a.setItem(SD.QUICK_KEY, JSON.stringify(cfgs));
    SD.migrateQuickConfigsInStorage(a);
    const bk = JSON.parse(a.getItem(SD.QUICK_BACKUP_KEY));
    assert.equal(bk.length, 1);
    assert.equal(bk[0].id, 1);
    assert.equal(SD.loadState(a).shops[0].products[0].name, '5'); // 數字標題轉成字串

    // 賣場資料壞掉：不搬、不覆蓋
    const b = mem();
    b.setItem(SD.STORAGE_KEY, '{bad');
    b.setItem(SD.QUICK_KEY, JSON.stringify(cfgs));
    assert.equal(SD.migrateQuickConfigsInStorage(b).moved, 0);
    assert.equal(b.getItem(SD.STORAGE_KEY), '{bad');
    assert.equal(JSON.parse(b.getItem(SD.QUICK_KEY)).length, 1);

    // 賣場缺 products／settings：補齊後照常搬
    const c = mem();
    c.setItem(SD.STORAGE_KEY, JSON.stringify({ shops: [{ id: 'x', name: 'x' }] }));
    c.setItem(SD.QUICK_KEY, JSON.stringify(cfgs));
    assert.equal(SD.migrateQuickConfigsInStorage(c).moved, 1);
    assert.equal(SD.loadState(c).shops[0].products.length, 1);

    // 讀完後清單被另一個分頁改掉：不搬
    const d = mem();
    d.setItem(SD.QUICK_KEY, JSON.stringify(cfgs));
    const realGet = d.getItem;
    let n = 0;
    d.getItem = k => { if (k === SD.QUICK_KEY && ++n > 1) return '[]'; return realGet(k); };
    assert.equal(SD.migrateQuickConfigsInStorage(d).moved, 0);
    assert.equal(realGet(SD.STORAGE_KEY), null);
});

test('快速計算選的類別：存成依類別費率，帶回快速計算時保留類別', () => {
    const ctx = mkCtx();
    const leaf = ctx.feeIndex.list.find(l => l.path.length >= 3);
    const q = new URLSearchParams({ cost: '100', sell: '300', fee: String(leaf.general), cat: leaf.path.join(' > ') });
    const p = SD.productFromQuery(q, '有類別');
    assert.equal(p.fee.mode, 'category');
    assert.deepEqual(p.fee.path, leaf.path);
    const shop = SD.newShop('t', { seller: 'mall' });
    assert.equal(SD.resolveRate(p, 'mall', ctx), leaf.mall); // 依賣場類型取費率
    const back = new URLSearchParams(SD.quickCalcQuery(shop, p, p.variations[0], ctx));
    assert.equal(back.get('cat'), leaf.path.join(' > '));
    assert.equal(back.get('fee'), String(leaf.mall));
    // 沒有 cat：手動費率，帶回去也沒有 cat
    const m = SD.productFromQuery(new URLSearchParams({ fee: '6' }), '手動');
    assert.equal(m.fee.mode, 'manual');
    assert.equal(new URLSearchParams(SD.quickCalcQuery(shop, m, m.variations[0], ctx)).get('cat'), null);
});

test('CSV 匯入：匯出再匯入，蝦皮商品依商品 ID 合併規格、自建商品一列一個', () => {
    const ctx = mkCtx();
    const shop = SD.newShop('A');
    const own = SD.newProduct({ name: '手作, "杯子"', cost: 120, note: '多行\n備註' });
    own.fee.manualRate = 8.5;
    own.variations[0].price = 399;
    const sp = SD.newProduct({ shopeeItemId: '111', name: '蝦皮T恤' });
    sp.fee = { mode: 'manual', catId: null, catLabel: '', path: null, manualRate: 6, needsReview: false };
    sp.variations = [
        { id: 'a', shopeeVarId: '9001', name: '白,M', price: 290, stock: 5, cost: 100, draft: null },
        { id: 'b', shopeeVarId: '9002', name: '黑,L', price: 310, stock: 0, cost: null, draft: null },
    ];
    shop.products = [own, sp];
    const { products, errors } = SD.productsFromCsv(SD.shopCsv(shop, ctx));
    assert.deepEqual(errors, []);
    assert.equal(products.length, 2);
    const [o, s] = products;
    assert.equal(o.name, '手作, "杯子"');
    assert.equal(o.note, '多行\n備註');
    assert.equal(o.cost, 120);
    assert.equal(o.shopeeItemId, null);
    assert.equal(o.fee.manualRate, 8.5);
    assert.equal(o.variations[0].price, 399);
    assert.equal(s.shopeeItemId, '111');
    assert.deepEqual(s.variations.map(v => [v.shopeeVarId, v.name, v.price, v.stock, v.cost]), [['9001', '白,M', 290, 5, 100], ['9002', '黑,L', 310, 0, null]]);
    // 匯入後算出來的淨利和匯出前一樣
    const before = SD.variationMetrics(shop, sp, sp.variations[0], ctx).regular.profit;
    const after = SD.variationMetrics({ ...shop, products }, s, s.variations[0], ctx).regular.profit;
    assert.equal(after, before);
});

test('CSV 匯入：缺欄位、壞數字、重複選項 ID 都回錯誤', () => {
    assert.match(SD.productsFromCsv('名稱,價格\na,1').errors[0], /缺少欄位/);
    assert.match(SD.productsFromCsv('').errors[0], /空的/);
    assert.match(SD.productsFromCsv('商品名稱,售價\n').errors[0], /沒有商品/);
    const r = SD.productsFromCsv('商品名稱,售價,庫存,蝦皮商品ID,蝦皮選項ID\n,10,,,\nx,abc,,,\ny,10,1.5,,\nz,10,1,5,7\nz,10,1,5,7');
    assert.equal(r.errors.length, 4);
    assert.match(r.errors[0], /第 2 列：商品名稱是空的/);
    assert.match(r.errors[1], /第 3 列：售價/);
    assert.match(r.errors[2], /第 4 列：庫存/);
    assert.match(r.errors[3], /第 6 列.*重複/);
    // 欄位順序不拘、CRLF、千分位、% 都能讀；沒有費率的蝦皮商品走 auto
    const ok = SD.productsFromCsv('﻿售價,商品名稱,成交手續費率,蝦皮商品ID\r\n"1,299",A,5.5%,\r\n100,B,,42\r\n');
    assert.deepEqual(ok.errors, []);
    assert.equal(ok.products[0].variations[0].price, 1299);
    assert.equal(ok.products[0].fee.manualRate, 5.5);
    assert.equal(ok.products[1].fee.mode, 'auto');
    assert.equal(ok.products[1].variations[0].shopeeVarId, '42');
});

test('CSV 商品分類欄：依類別、依蝦皮分類、手動三種都能匯出再還原', () => {
    const ctx = mkCtx();
    const shop = SD.newShop('A');
    const byCat = SD.newProduct({ name: '依類別' });
    byCat.fee = { mode: 'category', catId: null, catLabel: '', path: ['男生衣著', '上衣'], manualRate: 6, needsReview: false };
    const byShopee = SD.newProduct({ shopeeItemId: '200', name: '依蝦皮分類' });
    byShopee.fee = { mode: 'auto', catId: '101391', catLabel: '收藏品 - 運動周邊', path: null, manualRate: null, needsReview: false };
    byShopee.variations = [{ id: 'v', shopeeVarId: '201', name: '', price: 500, stock: 1, cost: 100, draft: null }];
    const manual = SD.newProduct({ name: '手動' });
    manual.fee.manualRate = 7.5;
    shop.products = [byCat, byShopee, manual];
    const csv = SD.shopCsv(shop, ctx);
    const lines = csv.replace(/^﻿/, '').split('\r\n');
    assert.ok(lines[0].endsWith(',備註,商品分類'), '商品分類是最後一欄');
    assert.ok(lines[1].endsWith(',男生衣著 > 上衣'));
    assert.ok(lines[2].endsWith(',蝦皮分類 101391 - 收藏品 - 運動周邊'));
    assert.ok(lines[3].endsWith(','));
    const { products, errors } = SD.productsFromCsv(csv);
    assert.deepEqual(errors, []);
    assert.deepEqual([products[0].fee.mode, products[0].fee.path], ['category', ['男生衣著', '上衣']]);
    assert.deepEqual([products[1].fee.mode, products[1].fee.catId, products[1].fee.catLabel], ['auto', '101391', '收藏品 - 運動周邊']);
    assert.deepEqual([products[2].fee.mode, products[2].fee.manualRate], ['manual', 7.5]);
    // 還原後費率和匯出前一樣（依分類算，不是寫死成手動）
    products.forEach((p, i) => assert.equal(SD.resolveRate(p, 'general', ctx), SD.resolveRate(shop.products[i], 'general', ctx)));
    // 再匯出一次，內容不變
    assert.equal(SD.shopCsv({ ...shop, products }, ctx), csv);
});

test('CSV 商品分類欄：舊版 CSV（沒有這欄）照舊用費率欄；只寫「蝦皮分類」；找不到的類別', () => {
    const old = SD.productsFromCsv('商品名稱,規格,蝦皮商品ID,蝦皮選項ID,進價,售價,庫存,成交手續費率,一般日淨利,一般日利潤率,促銷檔期淨利,促銷檔期利潤率,備註\nA,,,,10,100,,8,,,,,');
    assert.deepEqual([old.products[0].fee.mode, old.products[0].fee.manualRate], ['manual', 8]);
    const r = SD.productsFromCsv('商品名稱,售價,蝦皮商品ID,商品分類\nB,100,5,蝦皮分類\nC,100,,不存在 > 類別');
    assert.deepEqual([r.products[0].fee.mode, r.products[0].fee.catId], ['auto', null]);
    assert.deepEqual(r.products[1].fee.path, ['不存在', '類別']);
    assert.equal(SD.resolveRate(r.products[1], 'general', mkCtx()), null);
});
