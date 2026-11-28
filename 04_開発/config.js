// =============================================================
// config.js
// MAIN world（content.js）で読み込む。
// =============================================================
globalThis.WLS_CONFIG = Object.freeze({

    // ほしいものリストAPIを見分ける文字列（すべて含むURLを対象にする）
    apiUrlKeys: [
        "/dw/shop/",
        "/customers/",
        "isWishlistAll=true",
    ],

    // 起動ボタンを出すページのパス（このパスで始まるページに出す）
    wishlistPath: "/wishlist",

    // 商品リンクの形式（{category} と {id} を差し替える）
    productUrl: "https://store-jp.nintendo.com/item/{category}/{id}",

    // 全件取得の調整値
    perPageTry:       200,      // 1回に要求する件数
    concurrency:      4,        // 同時に取得する本数
    retryCount:       2,        // 再試行の回数
    retryWaitMs:      800,      // 再試行の待ち時間（ミリ秒。回数に比例して延ばす）
    maxPages:         100,      // 取得するページ数の上限（暴走防止）

    // 読みの取得を待つ最大時間（ミリ秒）
    readingTimeoutMs: 60000,

    // 画面に出す文言（{name} の部分は処理側で差し替える）
    messages: {
        buttonLabel:      "名前順で全件表示",
        panelTitle:       "ほしいものリスト",
        closeLabel:       "閉じる",
        closeMark:        "×",
        keywordHolder:    "タイトル・よみで絞り込み",
        saleOnlyLabel:    "セール中のみ",
        sortNameAsc:      "名前順",
        sortNameDesc:     "名前順（逆）",
        sortPriceAsc:     "価格の安い順",
        sortPriceDesc:    "価格の高い順",
        loadingText:      "読み込み中…",
        progressText:     "読み込み中… {done} / {total} 件",
        countAll:         "{total} 件",
        countFiltered:    "{show} / {total} 件",
        emptyText:        "該当する商品がありません",
        noPriceText:      "—",
        discountText:     "{rate}%OFF",
        platformSwitch2:  "Switch 2版",
        platformSwitch:   "Switch版",
        fetchError:       "ほしいものリストを取得できませんでした。ページを再読み込みしてから、もう一度お試しください。",
        tooMany:          "件数が多いため、先頭の{count}件だけを表示しています。",
    },
});
