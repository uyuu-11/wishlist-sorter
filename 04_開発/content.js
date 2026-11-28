// =============================================================
// content.js（MAIN world／document_start）
// ほしいものリストAPIの通信を検出し、全件取得・並べ替え・一覧表示を行う。
// ページと同じ領域で動くため、全体を即時関数で囲み、ページ側へ変数を漏らさない。
// =============================================================
(() => {
    "use strict";

    // ---- 定数（reading.js と同じ値にする） ----
    const CON_MESSAGE_SOURCE = "WLS";
    const CON_REQUEST_TYPE = "WLS_READING_REQUEST";
    const CON_RESPONSE_TYPE = "WLS_READING_RESPONSE";

    // ---- 定数（設定と文言） ----
    const CON_APP_CONFIG = DEEP_FREEZE(globalThis.WLS_CONFIG);     // ページ側から書き換えられないよう中身まで凍結する
    const CON_APP_MESSAGE = CON_APP_CONFIG.messages;

    // ---- 定数（並べ替え） ----
    const CON_NAME_COLLATOR = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });
    // 並べ替えの選択肢（先頭が初期値）。表示名は config.js の messages の labelKey の項目
    const CON_SORT_OPTIONS = [
        { key: "NAME_ASC",   labelKey: "sortNameAsc",   compareFunc: (ITEM_A, ITEM_B) => COMPARE_BY_NAME(ITEM_A, ITEM_B) },
        { key: "NAME_DESC",  labelKey: "sortNameDesc",  compareFunc: (ITEM_A, ITEM_B) => COMPARE_BY_NAME(ITEM_B, ITEM_A) },
        { key: "PRICE_ASC",  labelKey: "sortPriceAsc",  compareFunc: (ITEM_A, ITEM_B) => COMPARE_BY_PRICE(ITEM_A, ITEM_B, 1) },
        { key: "PRICE_DESC", labelKey: "sortPriceDesc", compareFunc: (ITEM_A, ITEM_B) => COMPARE_BY_PRICE(ITEM_A, ITEM_B, -1) },
    ];

    // ---- 共通変数 ----
    const ORIGINAL_FETCH_FUNC = window.fetch;   // 置換前の fetch（拡張自身の取得に使う）
    let CAPTURED_API_URL = null;                // 検出したAPIの絶対URL
    let CAPTURED_API_HEADERS = {};              // 検出したリクエストヘッダー（メモリ上だけ）
    let START_BUTTON_ELEM = null;               // 起動ボタン
    let VIEW_ELEMENTS = null;                   // 一覧（オーバーレイ）の要素の参照
    let RUNNING_FLAG = false;                   // 取得中は true（二重押下防止）
    const VIEW_STATE = {                        // 表示中のデータと操作の状態
        ITEM_LIST: [],
        LOADED_FLAG: false,
        SORT_KEY: CON_SORT_OPTIONS[0].key,
        KEYWORD_TEXT: "",
        SALE_ONLY_FLAG: false,
    };

    MAIN_PROCESS();

    // =========================================================
    // メイン処理
    // =========================================================

    // 入口。通信のフックを設置し、起動ボタンの表示を始める
    function MAIN_PROCESS() {
        // ページの最初の通信を逃さないよう、DOMの構築を待たずにフックする
        HOOK_FETCH_API();
        HOOK_XHR_API();
        HOOK_HISTORY_API();

        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", WATCH_WISHLIST_PAGE, { once: true });
        } else {
            WATCH_WISHLIST_PAGE();
        }
    }

    // 起動ボタン押下時の統括。一覧を開き、全件取得 → 読みの付与 → 表示を行う
    async function RUN_SORT_VIEW() {
        // 取得中に押されたときは、閉じた一覧を表示し直すだけにする（取り直さない）
        if (RUNNING_FLAG) {
            SHOW_OVERLAY();
            return;
        }
        RENDER_OVERLAY();

        // APIの通信をまだ検出できていないときも、取得失敗と同じ案内にする（再読み込みで検出できる）
        if (!CAPTURED_API_URL) {
            SET_STATUS_TEXT(CON_APP_MESSAGE.fetchError);
            return;
        }

        RUNNING_FLAG = true;
        try {
            SET_STATUS_TEXT(CON_APP_MESSAGE.loadingText);
            let FETCH_RESULT;
            try {
                // 取得した件数を見出しの状態欄に出しながら取得する
                FETCH_RESULT = await FETCH_ALL_ITEMS((DONE_COUNT, TOTAL_COUNT) => {
                    SET_STATUS_TEXT(FORMAT_MESSAGE(CON_APP_MESSAGE.progressText, { done: DONE_COUNT, total: TOTAL_COUNT }));
                });
            } catch (ERROR_OBJ) {
                // 失敗の内訳はコンソールにだけ残し、画面にはまとめて1つの案内を出す
                console.warn("[WLS] 全件取得に失敗しました", ERROR_OBJ);
                SET_STATUS_TEXT(CON_APP_MESSAGE.fetchError);
                return;
            }

            // 読みを reading.js から受け取り、各商品に読みと検索用の文字列を付ける
            // 読みは文字列のものだけを使い、ないときは表記から作る
            SET_STATUS_TEXT(CON_APP_MESSAGE.loadingText);
            const TITLE_LIST = [...new Set(FETCH_RESULT.ITEM_LIST.map(WK_ITEM_DATA => WK_ITEM_DATA.label))];
            const READING_MAP = await REQUEST_READINGS(TITLE_LIST);
            for (const ITEM_DATA of FETCH_RESULT.ITEM_LIST) {
                const READING_TEXT = READING_MAP[ITEM_DATA.label];
                ITEM_DATA._reading = (typeof READING_TEXT === "string" && READING_TEXT !== "")
                    ? READING_TEXT
                    : NORMALIZE_SEARCH_TEXT(ITEM_DATA.label);
                ITEM_DATA._searchLabel = REMOVE_SPACE_TEXT(NORMALIZE_SEARCH_TEXT(ITEM_DATA.label));
                ITEM_DATA._searchReading = REMOVE_SPACE_TEXT(ITEM_DATA._reading);
            }

            VIEW_STATE.ITEM_LIST = FETCH_RESULT.ITEM_LIST;
            VIEW_STATE.LOADED_FLAG = true;

            SET_NOTE_TEXT(FETCH_RESULT.WARNING_TEXT);
            RENDER_ITEM_ROWS();
        } finally {
            RUNNING_FLAG = false;
        }
    }

    // =========================================================
    // 通信の検出
    // =========================================================

    // window.fetch を置換し、ページが送ったURLとヘッダーを SAVE_API_REQUEST に渡す
    function HOOK_FETCH_API() {
        window.fetch = function (...FETCH_ARG_LIST) {
            try {
                const [INPUT_VALUE, INIT_OPTION] = FETCH_ARG_LIST;
                SAVE_API_REQUEST(GET_REQUEST_URL(INPUT_VALUE), () => GET_HEADER_MAP(INPUT_VALUE, INIT_OPTION));
            } catch (ERROR_OBJ) {
                console.warn("[WLS] fetch の検出に失敗しました", ERROR_OBJ);
            }
            // 失敗してもページ本来の通信は必ず続ける
            return ORIGINAL_FETCH_FUNC.apply(this, FETCH_ARG_LIST);
        };
    }

    // XMLHttpRequest の open / setRequestHeader / send を置換し、URLとヘッダーを記録する
    function HOOK_XHR_API() {
        const XHR_PROTO_OBJ = XMLHttpRequest.prototype;
        const ORIGINAL_OPEN_FUNC = XHR_PROTO_OBJ.open;
        const ORIGINAL_HEADER_FUNC = XHR_PROTO_OBJ.setRequestHeader;
        const ORIGINAL_SEND_FUNC = XHR_PROTO_OBJ.send;

        XHR_PROTO_OBJ.open = function (...OPEN_ARG_LIST) {
            try {
                this.WLS_REQUEST_URL = String(OPEN_ARG_LIST[1] ?? "");
                this.WLS_REQUEST_HEADERS = {};
            } catch (ERROR_OBJ) {
                console.warn("[WLS] XHR の検出に失敗しました", ERROR_OBJ);
            }
            return ORIGINAL_OPEN_FUNC.apply(this, OPEN_ARG_LIST);
        };

        XHR_PROTO_OBJ.setRequestHeader = function (...HEADER_ARG_LIST) {
            try {
                if (this.WLS_REQUEST_HEADERS) {
                    this.WLS_REQUEST_HEADERS[String(HEADER_ARG_LIST[0]).toLowerCase()] = String(HEADER_ARG_LIST[1]);
                }
            } catch (ERROR_OBJ) {
                console.warn("[WLS] XHR の検出に失敗しました", ERROR_OBJ);
            }
            return ORIGINAL_HEADER_FUNC.apply(this, HEADER_ARG_LIST);
        };

        XHR_PROTO_OBJ.send = function (...SEND_ARG_LIST) {
            try {
                const XHR_HEADER_MAP = this.WLS_REQUEST_HEADERS || {};
                SAVE_API_REQUEST(this.WLS_REQUEST_URL, () => XHR_HEADER_MAP);
            } catch (ERROR_OBJ) {
                console.warn("[WLS] XHR の検出に失敗しました", ERROR_OBJ);
            }
            return ORIGINAL_SEND_FUNC.apply(this, SEND_ARG_LIST);
        };
    }

    // ページのURL切り替え（SPA）を検知して、起動ボタンの表示を切り替える
    function HOOK_HISTORY_API() {
        for (const METHOD_NAME of ["pushState", "replaceState"]) {
            const ORIGINAL_METHOD_FUNC = history[METHOD_NAME];
            history[METHOD_NAME] = function (...HISTORY_ARG_LIST) {
                const RESULT_VALUE = ORIGINAL_METHOD_FUNC.apply(this, HISTORY_ARG_LIST);
                try {
                    WATCH_WISHLIST_PAGE();
                } catch (ERROR_OBJ) {
                    console.warn("[WLS] ページ切り替えの検知に失敗しました", ERROR_OBJ);
                }
                return RESULT_VALUE;
            };
        }
        window.addEventListener("popstate", WATCH_WISHLIST_PAGE);
    }

    // ほしいものリストAPIの通信なら、URLとヘッダーをメモリ上に覚える
    // HEADER_GETTER_FUNC：ヘッダーの取り出しは対象の通信のときだけ行う
    function SAVE_API_REQUEST(URL_TEXT, HEADER_GETTER_FUNC) {
        if (!URL_TEXT) return;
        if (!CON_APP_CONFIG.apiUrlKeys.every(WK_API_KEY => URL_TEXT.includes(WK_API_KEY))) return;
        CAPTURED_API_URL = new URL(URL_TEXT, location.href).href;
        // トークンの更新に追従するため、毎回最新の内容で上書きする
        CAPTURED_API_HEADERS = { ...HEADER_GETTER_FUNC() };
    }

    // =========================================================
    // 起動ボタン
    // =========================================================

    // 今のページがほしいものリストなら起動ボタンを出し、ほかのページでは隠す
    function WATCH_WISHLIST_PAGE() {
        if (!document.body) return;

        if (!location.pathname.startsWith(CON_APP_CONFIG.wishlistPath)) {
            if (START_BUTTON_ELEM) START_BUTTON_ELEM.style.display = "none";
            HIDE_OVERLAY();
            return;
        }

        if (!START_BUTTON_ELEM) START_BUTTON_ELEM = CREATE_START_BUTTON();
        // ボタンが外れていたら付け直す（確認するのはこの関数が呼ばれたとき＝ページを開いたとき・URLの切り替え時だけ）
        if (!START_BUTTON_ELEM.isConnected) document.body.appendChild(START_BUTTON_ELEM);
        START_BUTTON_ELEM.style.display = "";
    }

    // 右下に固定表示する起動ボタンを作る（ページへの追加は呼び出し側で行う）
    function CREATE_START_BUTTON() {
        const BUTTON_ELEM = document.createElement("button");
        BUTTON_ELEM.type = "button";
        BUTTON_ELEM.textContent = CON_APP_MESSAGE.buttonLabel;
        Object.assign(BUTTON_ELEM.style, {
            position: "fixed",
            right: "20px",
            bottom: "20px",
            zIndex: "2147483646",
            padding: "12px 18px",
            border: "none",
            borderRadius: "24px",
            background: "#e60012",
            color: "#fff",
            fontSize: "14px",
            fontWeight: "bold",
            cursor: "pointer",
            boxShadow: "0 2px 8px rgba(0,0,0,.25)",
        });
        BUTTON_ELEM.addEventListener("click", RUN_SORT_VIEW);
        return BUTTON_ELEM;
    }

    // =========================================================
    // 全件取得
    // =========================================================

    // 1ページ目でサイトの上限件数を確かめ、残りのページを並行して取得してまとめる
    // ON_PROGRESS_FUNC(取得済みの件数, 総件数)：進み具合の表示に使う
    // 戻り値：{ ITEM_LIST: 商品の配列, WARNING_TEXT: 注記欄に出す文言（なければ空文字） }
    async function FETCH_ALL_ITEMS(ON_PROGRESS_FUNC) {
        const PAGE_RESULT_LIST = [];
        let WARNING_TEXT = "";

        // 1ページ目は多めの件数で要求し、総件数とサイトの上限を確かめる
        const FIRST_RESULT = await FETCH_PAGE_RETRY(1, CON_APP_CONFIG.perPageTry);
        const FIRST_COUNT = FIRST_RESULT.ITEM_LIST.length;
        const TOTAL_COUNT = Number.isFinite(FIRST_RESULT.TOTAL_COUNT) ? FIRST_RESULT.TOTAL_COUNT : FIRST_COUNT;
        PAGE_RESULT_LIST[1] = FIRST_RESULT.ITEM_LIST;
        ON_PROGRESS_FUNC(Math.min(FIRST_COUNT, TOTAL_COUNT), TOTAL_COUNT);

        if (FIRST_COUNT === 0 && TOTAL_COUNT > 0) {
            throw new Error("総件数があるのに商品の配列が空です");
        }

        if (FIRST_COUNT > 0 && FIRST_COUNT < TOTAL_COUNT) {
            // 返ってきた件数をサイトの上限とみなす（1ページ目は先頭から上限件数ぶんなのでそのまま使う）
            const PAGE_LIMIT_NUM = FIRST_COUNT;
            let PAGE_COUNT_NUM = Math.ceil(TOTAL_COUNT / PAGE_LIMIT_NUM);
            if (PAGE_COUNT_NUM > CON_APP_CONFIG.maxPages) {
                // 暴走防止のため上限ページ数で打ち切り、そのことを注記欄で知らせる
                PAGE_COUNT_NUM = CON_APP_CONFIG.maxPages;
                WARNING_TEXT = FORMAT_MESSAGE(CON_APP_MESSAGE.tooMany, { count: PAGE_COUNT_NUM * PAGE_LIMIT_NUM });
            }
            let DONE_COUNT = FIRST_COUNT;
            await FETCH_REST_PAGES(PAGE_RESULT_LIST, PAGE_COUNT_NUM, PAGE_LIMIT_NUM, PAGE_ITEM_COUNT => {
                DONE_COUNT += PAGE_ITEM_COUNT;
                ON_PROGRESS_FUNC(Math.min(DONE_COUNT, TOTAL_COUNT), TOTAL_COUNT);
            });
        }

        return { ITEM_LIST: MERGE_PAGE_ITEMS(PAGE_RESULT_LIST), WARNING_TEXT };
    }

    // 2ページ目以降を最大 config.concurrency 本ずつ同時に取得する。1本でも失敗したら全体を失敗にする
    // 失敗したときも、取得中のほかのワーカーがすべて終わってから失敗を返す（後から進み具合の表示で上書きされないように）
    // ON_PAGE_DONE_FUNC(そのページの件数)：1ページ取り終えるたびに呼ぶ
    async function FETCH_REST_PAGES(PAGE_RESULT_LIST, PAGE_COUNT_NUM, PAGE_LIMIT_NUM, ON_PAGE_DONE_FUNC) {
        let NEXT_PAGE_NUM = 2;
        let FIRST_ERROR_OBJ = null;     // 最初に起きたエラー（起きたら新しい取得をやめる）
        const WORKER_COUNT_NUM = Math.max(1, Math.min(CON_APP_CONFIG.concurrency, PAGE_COUNT_NUM - 1));

        // ワーカー：次のページ番号を1つずつ取って取得する。例外は投げずに FIRST_ERROR_OBJ に残す
        async function RUN_PAGE_WORKER() {
            while (!FIRST_ERROR_OBJ && NEXT_PAGE_NUM <= PAGE_COUNT_NUM) {
                const PAGE_NUM = NEXT_PAGE_NUM++;
                try {
                    const PAGE_RESULT = await FETCH_PAGE_RETRY(PAGE_NUM, PAGE_LIMIT_NUM);
                    if (FIRST_ERROR_OBJ) return;    // ほかが失敗済みなら、結果も進み具合も捨てる
                    PAGE_RESULT_LIST[PAGE_NUM] = PAGE_RESULT.ITEM_LIST;
                    ON_PAGE_DONE_FUNC(PAGE_RESULT.ITEM_LIST.length);
                } catch (ERROR_OBJ) {
                    if (!FIRST_ERROR_OBJ) FIRST_ERROR_OBJ = ERROR_OBJ;
                }
            }
        }

        const WORKER_LIST = [];
        for (let WORKER_INDEX = 0; WORKER_INDEX < WORKER_COUNT_NUM; WORKER_INDEX++) {
            WORKER_LIST.push(RUN_PAGE_WORKER());
        }
        await Promise.all(WORKER_LIST);     // 全ワーカーの終了を待ってから
        if (FIRST_ERROR_OBJ) throw FIRST_ERROR_OBJ;
    }

    // 1ページ分を取得する。一時的なエラー（429・5xx・通信エラー）は待ち時間を延ばしながら再試行する
    // 失敗の内訳（ステータス）はエラーの文に入れてコンソールに残す
    async function FETCH_PAGE_RETRY(PAGE_NUM, PER_COUNT) {
        const REQUEST_URL = BUILD_PAGE_URL(PAGE_NUM, PER_COUNT);
        let STATUS_CODE_NUM = 0;

        for (let TRY_COUNT_NUM = 1; TRY_COUNT_NUM <= CON_APP_CONFIG.retryCount + 1; TRY_COUNT_NUM++) {
            if (TRY_COUNT_NUM > 1) await WAIT_TIME_MS(CON_APP_CONFIG.retryWaitMs * (TRY_COUNT_NUM - 1));
            let RESPONSE_OBJ = null;
            try {
                // 元の fetch を使い、フックを通さない
                RESPONSE_OBJ = await ORIGINAL_FETCH_FUNC.call(window, REQUEST_URL, {
                    method: "GET",
                    headers: CAPTURED_API_HEADERS,
                    credentials: "include",
                });
                STATUS_CODE_NUM = RESPONSE_OBJ.status;
            } catch (ERROR_OBJ) {
                STATUS_CODE_NUM = 0;        // 通信エラー
            }

            if (STATUS_CODE_NUM === 200) return PARSE_PAGE_BODY(RESPONSE_OBJ);
            if (!IS_RETRY_STATUS(STATUS_CODE_NUM)) break;
        }
        throw new Error(`ページ ${PAGE_NUM} の取得に失敗しました（HTTP ${STATUS_CODE_NUM}、0 は通信エラー）`);
    }

    // 応答のJSONから、商品の配列と総件数だけを取り出す（アカウント情報とかがあるから読まないように）
    async function PARSE_PAGE_BODY(RESPONSE_OBJ) {
        let BODY_JSON;
        try {
            BODY_JSON = await RESPONSE_OBJ.json();
        } catch (ERROR_OBJ) {
            throw new Error("応答をJSONとして読めませんでした");
        }
        const RAW_ITEM_LIST = BODY_JSON ? BODY_JSON.c_original_allWishList : null;
        if (!Array.isArray(RAW_ITEM_LIST)) {
            throw new Error("応答に商品の配列（c_original_allWishList）がありません");
        }
        return {
            ITEM_LIST: RAW_ITEM_LIST.map(PICK_ITEM_FIELDS),
            TOTAL_COUNT: Number(BODY_JSON.c_original_allWishList_total),
        };
    }

    // 商品1件から、使う項目だけを取り出す。商品がオブジェクトでなければ形式エラーにする
    function PICK_ITEM_FIELDS(RAW_ITEM_DATA) {
        if (!RAW_ITEM_DATA || typeof RAW_ITEM_DATA !== "object") {
            throw new Error("商品の形式が違います");
        }
        const RAW_PRICE_SET = RAW_ITEM_DATA.priceSet || {};
        return {
            id: RAW_ITEM_DATA.id ?? null,
            label: String(RAW_ITEM_DATA.label ?? ""),
            imageUrl: RAW_ITEM_DATA.imageUrl || "",
            priceSet: {
                price: TO_PRICE_NUM(RAW_PRICE_SET.price),
                salePrice: TO_PRICE_NUM(RAW_PRICE_SET.salePrice),
            },
            categoryId: RAW_ITEM_DATA.categoryId || "",
            categoryName: RAW_ITEM_DATA.categoryName || "",
            variationText: RAW_ITEM_DATA.variationText || "",
            variationMasterId: RAW_ITEM_DATA.variationMasterId || "",
            platformText: GET_PLATFORM_TEXT(RAW_ITEM_DATA.isSuper),
            _reading: "",           // 読み（並べ替えに使う）
            _searchLabel: "",       // 検索用のタイトル（正規化して空白を除いたもの）
            _searchReading: "",     // 検索用の読み（空白を除いたもの）
        };
    }

    // 検出したAPIのURLの page と per を差し替える（顧客IDなどはページが送ったまま）
    function BUILD_PAGE_URL(PAGE_NUM, PER_COUNT) {
        const WK_URL_OBJ = new URL(CAPTURED_API_URL);
        WK_URL_OBJ.searchParams.set("page", String(PAGE_NUM));
        WK_URL_OBJ.searchParams.set("per", String(PER_COUNT));
        return WK_URL_OBJ.href;
    }

    // ページ順に商品をつなげ、id の重複を除く
    function MERGE_PAGE_ITEMS(PAGE_RESULT_LIST) {
        const SEEN_ID_SET = new Set();
        const MERGED_ITEM_LIST = [];
        for (const PAGE_ITEM_LIST of PAGE_RESULT_LIST) {
            if (!PAGE_ITEM_LIST) continue;      // 0番目（未使用）など
            for (const ITEM_DATA of PAGE_ITEM_LIST) {
                if (ITEM_DATA.id !== null && ITEM_DATA.id !== "") {
                    if (SEEN_ID_SET.has(ITEM_DATA.id)) continue;
                    SEEN_ID_SET.add(ITEM_DATA.id);
                }
                MERGED_ITEM_LIST.push(ITEM_DATA);
            }
        }
        return MERGED_ITEM_LIST;
    }

    // =========================================================
    // 読み（reading.js とのやり取り）
    // =========================================================

    // reading.js にタイトル一覧を送り、{ タイトル: 読み } を受け取る。時間切れ・失敗時は {} を返す
    function REQUEST_READINGS(TITLE_LIST) {
        return new Promise(RESOLVE_FUNC => {
            // ページ側のスクリプトに応答を偽装されにくいよう、推測できない乱数のIDにする
            const REQUEST_ID_TEXT = crypto.randomUUID();
            let TIMER_ID_NUM = 0;

            // どの経路で返すときも、受信とタイマーを解除してから返す
            const FINISH_REQUEST = (READING_MAP) => {
                window.removeEventListener("message", ON_RESPONSE_MESSAGE);
                clearTimeout(TIMER_ID_NUM);
                RESOLVE_FUNC(READING_MAP);
            };

            function ON_RESPONSE_MESSAGE(EVENT_OBJ) {
                const RESPONSE_DATA = EVENT_OBJ.data;
                if (EVENT_OBJ.source !== window || !RESPONSE_DATA) return;
                if (RESPONSE_DATA.source !== CON_MESSAGE_SOURCE || RESPONSE_DATA.requestId !== REQUEST_ID_TEXT) return;
                if (RESPONSE_DATA.type !== CON_RESPONSE_TYPE) return;
                const IS_VALID_MAP = RESPONSE_DATA.ok && RESPONSE_DATA.readings && typeof RESPONSE_DATA.readings === "object";
                if (!IS_VALID_MAP) console.warn("[WLS] 読みの取得に失敗しました", RESPONSE_DATA.error);
                FINISH_REQUEST(IS_VALID_MAP ? RESPONSE_DATA.readings : {});
            }

            window.addEventListener("message", ON_RESPONSE_MESSAGE);
            TIMER_ID_NUM = setTimeout(() => {
                console.warn("[WLS] 読みの取得が時間切れになりました");
                FINISH_REQUEST({});
            }, CON_APP_CONFIG.readingTimeoutMs);

            window.postMessage({
                source: CON_MESSAGE_SOURCE,
                type: CON_REQUEST_TYPE,
                requestId: REQUEST_ID_TEXT,
                titles: TITLE_LIST,
            }, location.origin);
        });
    }

    // =========================================================
    // 一覧（オーバーレイ）
    // =========================================================

    // 一覧を表示し、中身を空にする
    function RENDER_OVERLAY() {
        SHOW_OVERLAY();
        VIEW_ELEMENTS.LIST_BODY_ELEM.replaceChildren();
        SET_STATUS_TEXT("");
        SET_NOTE_TEXT("");
        VIEW_STATE.ITEM_LIST = [];
        VIEW_STATE.LOADED_FLAG = false;
    }

    // オーバーレイの要素を作り、操作のイベントを登録する（ストアのCSSの影響を受けないよう Shadow DOM に入れる）
    // ページへの追加は呼び出し側で行う
    function CREATE_OVERLAY() {
        const HOST_ELEM = document.createElement("div");
        Object.assign(HOST_ELEM.style, { position: "fixed", inset: "0", zIndex: "2147483647" });
        const SHADOW_ROOT = HOST_ELEM.attachShadow({ mode: "closed" });

        const STYLE_ELEM = document.createElement("style");
        STYLE_ELEM.textContent = GET_OVERLAY_STYLE();

        // 見出し行（タイトル・状態欄・閉じる）
        const HEAD_ROW_ELEM = MAKE_ELEMENT("div", "wls-head");
        const STATUS_TEXT_ELEM = MAKE_ELEMENT("span", "wls-status");
        const CLOSE_BUTTON_ELEM = MAKE_ELEMENT("button", "wls-close", CON_APP_MESSAGE.closeMark);
        CLOSE_BUTTON_ELEM.type = "button";
        CLOSE_BUTTON_ELEM.title = CON_APP_MESSAGE.closeLabel;
        HEAD_ROW_ELEM.append(MAKE_ELEMENT("strong", "", CON_APP_MESSAGE.panelTitle), STATUS_TEXT_ELEM, CLOSE_BUTTON_ELEM);

        // 操作行（並べ替え・キーワード・セール中のみ）
        const TOOL_ROW_ELEM = MAKE_ELEMENT("div", "wls-tools");
        const SORT_SELECT_ELEM = MAKE_ELEMENT("select", "wls-sort");
        for (const SORT_OPTION of CON_SORT_OPTIONS) {
            const OPTION_ELEM = MAKE_ELEMENT("option", "", CON_APP_MESSAGE[SORT_OPTION.labelKey]);
            OPTION_ELEM.value = SORT_OPTION.key;
            SORT_SELECT_ELEM.appendChild(OPTION_ELEM);
        }
        SORT_SELECT_ELEM.value = VIEW_STATE.SORT_KEY;

        const KEYWORD_INPUT_ELEM = MAKE_ELEMENT("input", "wls-search");
        KEYWORD_INPUT_ELEM.type = "search";
        KEYWORD_INPUT_ELEM.placeholder = CON_APP_MESSAGE.keywordHolder;

        const SALE_LABEL_ELEM = document.createElement("label");
        const SALE_CHECK_ELEM = document.createElement("input");
        SALE_CHECK_ELEM.type = "checkbox";
        SALE_LABEL_ELEM.append(SALE_CHECK_ELEM, MAKE_ELEMENT("span", "", CON_APP_MESSAGE.saleOnlyLabel));
        TOOL_ROW_ELEM.append(SORT_SELECT_ELEM, KEYWORD_INPUT_ELEM, SALE_LABEL_ELEM);

        // 注記欄（件数が多く打ち切ったときだけ出す）と一覧
        const NOTE_TEXT_ELEM = MAKE_ELEMENT("div", "wls-note");
        const LIST_BODY_ELEM = MAKE_ELEMENT("ul", "wls-list");

        const PANEL_ELEM = MAKE_ELEMENT("div", "wls-panel");
        PANEL_ELEM.append(HEAD_ROW_ELEM, TOOL_ROW_ELEM, NOTE_TEXT_ELEM, LIST_BODY_ELEM);
        const OVERLAY_ELEM = MAKE_ELEMENT("div", "wls-overlay");
        OVERLAY_ELEM.appendChild(PANEL_ELEM);
        SHADOW_ROOT.append(STYLE_ELEM, OVERLAY_ELEM);

        // 操作のイベント（変更時は状態を更新して表示し直す。再取得はしない）
        SORT_SELECT_ELEM.addEventListener("change", () => {
            VIEW_STATE.SORT_KEY = SORT_SELECT_ELEM.value;
            RENDER_ITEM_ROWS();
        });
        KEYWORD_INPUT_ELEM.addEventListener("input", () => {
            VIEW_STATE.KEYWORD_TEXT = KEYWORD_INPUT_ELEM.value;
            RENDER_ITEM_ROWS();
        });
        SALE_CHECK_ELEM.addEventListener("change", () => {
            VIEW_STATE.SALE_ONLY_FLAG = SALE_CHECK_ELEM.checked;
            RENDER_ITEM_ROWS();
        });
        CLOSE_BUTTON_ELEM.addEventListener("click", HIDE_OVERLAY);
        // パネルの外側（暗い部分）を押したときも閉じる
        OVERLAY_ELEM.addEventListener("click", EVENT_OBJ => {
            if (EVENT_OBJ.target === OVERLAY_ELEM) HIDE_OVERLAY();
        });
        // 一覧の中のキー操作はストアのページへ伝えない（サイトのショートカットが反応しないように）。Esc はここで受ける
        for (const KEY_EVENT_NAME of ["keydown", "keyup", "keypress"]) {
            HOST_ELEM.addEventListener(KEY_EVENT_NAME, EVENT_OBJ => {
                EVENT_OBJ.stopPropagation();
                if (EVENT_OBJ.type === "keydown" && EVENT_OBJ.key === "Escape") HIDE_OVERLAY();
            });
        }
        // フォーカスが一覧の外にあるときの Esc
        document.addEventListener("keydown", EVENT_OBJ => {
            if (EVENT_OBJ.key === "Escape" && IS_OVERLAY_SHOWN()) HIDE_OVERLAY();
        });

        return { HOST_ELEM, STATUS_TEXT_ELEM, NOTE_TEXT_ELEM, LIST_BODY_ELEM };
    }

    // 絞り込み・並べ替えをして、一覧の行を作り直す
    function RENDER_ITEM_ROWS() {
        if (!VIEW_ELEMENTS || !VIEW_STATE.LOADED_FLAG) return;

        const FILTERED_ITEM_LIST = FILTER_ITEM_LIST(VIEW_STATE.ITEM_LIST, VIEW_STATE.KEYWORD_TEXT, VIEW_STATE.SALE_ONLY_FLAG);
        const SHOW_ITEM_LIST = SORT_ITEM_LIST(FILTERED_ITEM_LIST, VIEW_STATE.SORT_KEY);

        // 見出しの状態欄に件数を出す（絞り込み中は「表示件数 / 全件数」）
        const ALL_COUNT = VIEW_STATE.ITEM_LIST.length;
        SET_STATUS_TEXT(SHOW_ITEM_LIST.length === ALL_COUNT
            ? FORMAT_MESSAGE(CON_APP_MESSAGE.countAll, { total: ALL_COUNT })
            : FORMAT_MESSAGE(CON_APP_MESSAGE.countFiltered, { show: SHOW_ITEM_LIST.length, total: ALL_COUNT }));

        const ROW_FRAGMENT = document.createDocumentFragment();
        if (SHOW_ITEM_LIST.length === 0) {
            ROW_FRAGMENT.appendChild(MAKE_ELEMENT("li", "wls-empty", CON_APP_MESSAGE.emptyText));
        }
        for (const ITEM_DATA of SHOW_ITEM_LIST) {
            ROW_FRAGMENT.appendChild(CREATE_ITEM_ROW(ITEM_DATA));
        }
        VIEW_ELEMENTS.LIST_BODY_ELEM.replaceChildren(ROW_FRAGMENT);
    }

    // =========================================================
    // サブモジュール
    // =========================================================

    // キーワードとセール中のみの条件で商品を絞り込む
    // 入力・タイトル・読みのどれも空白を除いて比べる
    // タイトルと読みの検索用の文字列は、取得したときに作っておいたものを使う
    function FILTER_ITEM_LIST(ITEM_LIST, KEYWORD_TEXT, SALE_ONLY_FLAG) {
        const SEARCH_KEY_TEXT = REMOVE_SPACE_TEXT(NORMALIZE_SEARCH_TEXT(KEYWORD_TEXT));
        return ITEM_LIST.filter(ITEM_DATA => {
            if (SALE_ONLY_FLAG && !IS_ON_SALE(ITEM_DATA)) return false;
            if (!SEARCH_KEY_TEXT) return true;
            return ITEM_DATA._searchLabel.includes(SEARCH_KEY_TEXT)
                || ITEM_DATA._searchReading.includes(SEARCH_KEY_TEXT);
        });
    }

    // 選ばれた並べ替えの種類で並べ替える（元の配列は変えない）。種類が見つからなければ先頭の選択肢にする
    function SORT_ITEM_LIST(ITEM_LIST, SORT_KEY) {
        const SORT_OPTION = CON_SORT_OPTIONS.find(WK_SORT_OPTION => WK_SORT_OPTION.key === SORT_KEY) || CON_SORT_OPTIONS[0];
        return [...ITEM_LIST].sort(SORT_OPTION.compareFunc);
    }

    // 名前（読み → 表記）で比べる
    function COMPARE_BY_NAME(ITEM_A, ITEM_B) {
        return CON_NAME_COLLATOR.compare(ITEM_A._reading, ITEM_B._reading)
            || CON_NAME_COLLATOR.compare(ITEM_A.label, ITEM_B.label);
    }

    // 価格で比べる（DIRECTION_NUM：1 で安い順、-1 で高い順）。価格がない商品は、昇順・降順どちらでも末尾に置く
    function COMPARE_BY_PRICE(ITEM_A, ITEM_B, DIRECTION_NUM) {
        const PRICE_A = GET_ACTUAL_PRICE(ITEM_A);
        const PRICE_B = GET_ACTUAL_PRICE(ITEM_B);
        if (PRICE_A === null && PRICE_B === null) return COMPARE_BY_NAME(ITEM_A, ITEM_B);
        if (PRICE_A === null) return 1;
        if (PRICE_B === null) return -1;
        return (PRICE_A - PRICE_B) * DIRECTION_NUM || COMPARE_BY_NAME(ITEM_A, ITEM_B);
    }

    // 商品1件分の行を作る（すべて textContent で組み立て、innerHTML は使わない）
    // 左から：画像／タイトル（商品ページへのリンク）と種別／価格（セール時は元の価格・セール価格・割引率）
    function CREATE_ITEM_ROW(ITEM_DATA) {
        const ROW_ELEM = document.createElement("li");

        const IMAGE_ELEM = document.createElement("img");
        IMAGE_ELEM.alt = "";
        IMAGE_ELEM.loading = "lazy";
        if (ITEM_DATA.imageUrl) IMAGE_ELEM.src = ITEM_DATA.imageUrl;

        const INFO_CELL_ELEM = MAKE_ELEMENT("div", "wls-info");
        const PRODUCT_URL_TEXT = BUILD_PRODUCT_URL(ITEM_DATA);
        let TITLE_LINK_ELEM;
        if (PRODUCT_URL_TEXT) {
            TITLE_LINK_ELEM = MAKE_ELEMENT("a", "", ITEM_DATA.label);
            TITLE_LINK_ELEM.href = PRODUCT_URL_TEXT;
            TITLE_LINK_ELEM.target = "_blank";
            TITLE_LINK_ELEM.rel = "noopener noreferrer";
        } else {
            TITLE_LINK_ELEM = MAKE_ELEMENT("span", "wls-title", ITEM_DATA.label);
        }
        // 種別（例：ソフト / ダウンロード版 / Switch 2版）。値のない項目は飛ばす
        const KIND_TEXT = [ITEM_DATA.categoryName, ITEM_DATA.variationText, ITEM_DATA.platformText].filter(Boolean).join(" / ");
        INFO_CELL_ELEM.append(TITLE_LINK_ELEM, MAKE_ELEMENT("small", "", KIND_TEXT));

        const PRICE_CELL_ELEM = MAKE_ELEMENT("div", "wls-price");
        if (IS_ON_SALE(ITEM_DATA)) {
            PRICE_CELL_ELEM.append(
                MAKE_ELEMENT("s", "", FORMAT_PRICE(ITEM_DATA.priceSet.price)),
                MAKE_ELEMENT("b", "wls-sale-price", FORMAT_PRICE(ITEM_DATA.priceSet.salePrice)),
                MAKE_ELEMENT("span", "wls-off", FORMAT_MESSAGE(CON_APP_MESSAGE.discountText, { rate: GET_DISCOUNT_RATE(ITEM_DATA) })));
        } else {
            PRICE_CELL_ELEM.textContent = FORMAT_PRICE(ITEM_DATA.priceSet.price);
        }

        ROW_ELEM.append(IMAGE_ELEM, INFO_CELL_ELEM, PRICE_CELL_ELEM);
        return ROW_ELEM;
    }

    // 機種の表示名を返す（多分、isSuper が true なら Switch 2、false なら Switch）
    // 項目がない・true／false 以外のときは空文字（種別の欄に何も足さない）
    function GET_PLATFORM_TEXT(IS_SUPER_VALUE) {
        if (IS_SUPER_VALUE === true) return CON_APP_MESSAGE.platformSwitch2;
        if (IS_SUPER_VALUE === false) return CON_APP_MESSAGE.platformSwitch;
        return "";
    }

    // 商品ページのURLを作る。作れなければ空文字
    function BUILD_PRODUCT_URL(ITEM_DATA) {
        if (!ITEM_DATA.categoryId || !ITEM_DATA.variationMasterId) return "";
        return CON_APP_CONFIG.productUrl
            .replace("{category}", encodeURIComponent(ITEM_DATA.categoryId))
            .replace("{id}", encodeURIComponent(ITEM_DATA.variationMasterId));
    }

    // セール中か（セール価格があり、通常価格より安い）
    function IS_ON_SALE(ITEM_DATA) {
        const PRICE_NUM = ITEM_DATA.priceSet.price;
        const SALE_PRICE_NUM = ITEM_DATA.priceSet.salePrice;
        return SALE_PRICE_NUM !== null && PRICE_NUM !== null && SALE_PRICE_NUM < PRICE_NUM;
    }

    // 実際の価格（セール中ならセール価格、そうでなければ通常価格）。なければ null
    // 画面の表示と同じく IS_ON_SALE で判定する
    function GET_ACTUAL_PRICE(ITEM_DATA) {
        return IS_ON_SALE(ITEM_DATA) ? ITEM_DATA.priceSet.salePrice : ITEM_DATA.priceSet.price;
    }

    // 割引率（%）。セール中の商品にだけ使う（通常価格が0以下のときは0）
    function GET_DISCOUNT_RATE(ITEM_DATA) {
        const PRICE_NUM = ITEM_DATA.priceSet.price;
        if (PRICE_NUM <= 0) return 0;
        return Math.round((PRICE_NUM - ITEM_DATA.priceSet.salePrice) / PRICE_NUM * 100);
    }

    // 価格を数値にそろえる。値がない・数値でなければ null
    function TO_PRICE_NUM(PRICE_VALUE) {
        if (PRICE_VALUE === null || PRICE_VALUE === undefined || PRICE_VALUE === "") return null;
        const PRICE_NUM = Number(PRICE_VALUE);
        return Number.isFinite(PRICE_NUM) ? PRICE_NUM : null;
    }

    // 価格の表示文字列（例：¥1,980）。価格がなければ noPriceText（「—」）
    function FORMAT_PRICE(PRICE_NUM) {
        return PRICE_NUM === null ? CON_APP_MESSAGE.noPriceText : `¥${PRICE_NUM.toLocaleString("ja-JP")}`;
    }

    // 検索・比較用に文字列をそろえる（NFKC、小文字、カタカナ→ひらがな、前後の空白除去）
    function NORMALIZE_SEARCH_TEXT(SOURCE_TEXT) {
        if (SOURCE_TEXT === null || SOURCE_TEXT === undefined) return "";
        return String(SOURCE_TEXT)
            .normalize("NFKC")
            .toLowerCase()
            .replace(/[ァ-ヶ]/g, WK_KANA_CHAR => String.fromCharCode(WK_KANA_CHAR.charCodeAt(0) - 0x60))
            .trim();
    }

    // 空白（全角の空白も含む）をすべて取り除く
    function REMOVE_SPACE_TEXT(SOURCE_TEXT) {
        return SOURCE_TEXT.replace(/\s+/g, "");
    }

    // fetch の第1引数からURLを取り出す
    function GET_REQUEST_URL(INPUT_VALUE) {
        if (typeof INPUT_VALUE === "string") return INPUT_VALUE;
        if (INPUT_VALUE instanceof Request) return INPUT_VALUE.url;
        if (INPUT_VALUE instanceof URL) return INPUT_VALUE.href;
        return "";
    }

    // fetch の引数からヘッダーを取り出し、名前を小文字にしたオブジェクトにする
    function GET_HEADER_MAP(INPUT_VALUE, INIT_OPTION) {
        const HEADER_MAP = {};
        const HEADER_SOURCE = (INIT_OPTION && INIT_OPTION.headers)
            || (INPUT_VALUE instanceof Request ? INPUT_VALUE.headers : null);
        if (!HEADER_SOURCE) return HEADER_MAP;
        new Headers(HEADER_SOURCE).forEach((WK_HEADER_VALUE, WK_HEADER_NAME) => {
            HEADER_MAP[WK_HEADER_NAME.toLowerCase()] = WK_HEADER_VALUE;
        });
        return HEADER_MAP;
    }

    // 再試行の対象のステータスか（429・500以上・通信エラー）
    function IS_RETRY_STATUS(STATUS_CODE_NUM) {
        return STATUS_CODE_NUM === 0 || STATUS_CODE_NUM === 429 || STATUS_CODE_NUM >= 500;
    }

    // 文言の {name} を差し替える
    function FORMAT_MESSAGE(TEMPLATE_TEXT, VALUE_MAP) {
        return TEMPLATE_TEXT.replace(/\{(\w+)\}/g, (WK_MATCH_TEXT, WK_KEY_NAME) =>
            (WK_KEY_NAME in VALUE_MAP ? String(VALUE_MAP[WK_KEY_NAME]) : WK_MATCH_TEXT));
    }

    // 指定したミリ秒だけ待つ
    function WAIT_TIME_MS(WAIT_MS_NUM) {
        return new Promise(RESOLVE_FUNC => setTimeout(RESOLVE_FUNC, WAIT_MS_NUM));
    }

    // オブジェクトを中身（入れ子の配列・オブジェクト）まで凍結して返す
    function DEEP_FREEZE(TARGET_VALUE) {
        if (TARGET_VALUE === null || typeof TARGET_VALUE !== "object") return TARGET_VALUE;
        for (const CHILD_VALUE of Object.values(TARGET_VALUE)) DEEP_FREEZE(CHILD_VALUE);
        return Object.freeze(TARGET_VALUE);
    }

    // 見出しの状態欄（進み具合・件数・案内・エラー）に文字を出す
    function SET_STATUS_TEXT(STATUS_TEXT) {
        if (VIEW_ELEMENTS) VIEW_ELEMENTS.STATUS_TEXT_ELEM.textContent = STATUS_TEXT;
    }

    // 注記欄に文字を出す（空なら隠す）
    function SET_NOTE_TEXT(NOTE_TEXT) {
        if (!VIEW_ELEMENTS) return;
        VIEW_ELEMENTS.NOTE_TEXT_ELEM.textContent = NOTE_TEXT;
        VIEW_ELEMENTS.NOTE_TEXT_ELEM.style.display = NOTE_TEXT ? "" : "none";
    }

    // 一覧を表示する（未作成なら作り、ページから外れていれば付け直す）。中身はそのまま
    function SHOW_OVERLAY() {
        if (!VIEW_ELEMENTS) VIEW_ELEMENTS = CREATE_OVERLAY();
        if (!VIEW_ELEMENTS.HOST_ELEM.isConnected) document.body.appendChild(VIEW_ELEMENTS.HOST_ELEM);
        VIEW_ELEMENTS.HOST_ELEM.style.display = "";
    }

    // 一覧を隠す
    function HIDE_OVERLAY() {
        if (VIEW_ELEMENTS) VIEW_ELEMENTS.HOST_ELEM.style.display = "none";
    }

    // 一覧を表示中か
    function IS_OVERLAY_SHOWN() {
        return !!VIEW_ELEMENTS && VIEW_ELEMENTS.HOST_ELEM.isConnected && VIEW_ELEMENTS.HOST_ELEM.style.display !== "none";
    }

    // 要素を作り、クラスと文字（textContent）を設定する
    function MAKE_ELEMENT(TAG_NAME, CLASS_TEXT, CONTENT_TEXT) {
        const NEW_ELEM = document.createElement(TAG_NAME);
        if (CLASS_TEXT) NEW_ELEM.className = CLASS_TEXT;
        if (CONTENT_TEXT !== undefined) NEW_ELEM.textContent = CONTENT_TEXT;
        return NEW_ELEM;
    }

    // オーバーレイのスタイル（Shadow DOM の中だけに効く。文字の書体はストアのページから引き継ぐ）
    function GET_OVERLAY_STYLE() {
        return `
            .wls-overlay{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;justify-content:center;align-items:center}
            .wls-panel{background:#fff;color:#222;width:min(760px,94vw);height:88vh;border-radius:12px;display:flex;flex-direction:column;overflow:hidden;font-size:14px;line-height:1.5;text-align:left}
            .wls-head{display:flex;align-items:center;gap:12px;padding:12px 16px 4px;background:#fdeeef}
            .wls-head strong{font-size:16px}
            .wls-status{color:#666;flex:1}
            .wls-close{border:none;background:none;font-size:22px;cursor:pointer;color:#666}
            .wls-tools{display:flex;gap:10px;align-items:center;padding:8px 16px 12px;background:#fdeeef;border-bottom:1px solid #f6d3d6;flex-wrap:wrap}
            .wls-tools select,.wls-tools input[type=search]{padding:6px 8px;border:1px solid #ccc;border-radius:6px;font-size:14px;font-family:inherit;background:#fff;color:#222}
            .wls-tools input[type=search]{flex:1;min-width:160px}
            .wls-tools label{display:flex;gap:4px;align-items:center;cursor:pointer}
            .wls-note{padding:6px 16px;font-size:12px;color:#8a5a00;background:#fff8e1;border-bottom:1px solid #f3e3b5}
            .wls-list{list-style:none;margin:0;padding:0;overflow-y:auto;flex:1}
            .wls-list li{display:flex;align-items:center;gap:12px;padding:8px 16px;border-bottom:1px solid #f2f2f2}
            .wls-list img{width:56px;height:56px;object-fit:cover;border-radius:6px;flex-shrink:0;background:#f4f4f4}
            .wls-info{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
            .wls-info a,.wls-title{color:#222;text-decoration:none;font-weight:bold}
            .wls-info a:hover{text-decoration:underline}
            .wls-info small{color:#888}
            .wls-price{text-align:right;white-space:nowrap;display:flex;flex-direction:column;align-items:flex-end}
            .wls-price s{color:#999;font-size:12px}
            .wls-sale-price{color:#e60012}
            .wls-off{font-size:11px;color:#fff;background:#e60012;border-radius:4px;padding:0 4px;margin-top:2px}
            .wls-list li.wls-empty{color:#888;justify-content:center;padding:24px 16px}
        `;
    }
})();
