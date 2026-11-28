// =============================================================
// reading.js（ISOLATED world／document_idle）
// content.js からタイトル一覧を受け取り、kuromoji.js でひらがなの読みを付けて返す。
// 読みは chrome.storage.local に保存し、新しいタイトルがあるときだけ辞書を読み込む。
// =============================================================
(() => {
    "use strict";

    // ---- 定数（content.js と同じ値にする） ----
    const CON_MESSAGE_SOURCE = "WLS";
    const CON_REQUEST_TYPE = "WLS_READING_REQUEST";
    const CON_RESPONSE_TYPE = "WLS_READING_RESPONSE";

    // ---- 定数（この処理だけで使う） ----
    const CON_READING_CACHE_KEY = "wls_readings_v1";    // 読みの保存キー（読みの付け方を変えたら番号を上げる）
    const CON_MAX_TITLE_COUNT = 5000;                   // 1回の要求で受け付けるタイトル数の上限
    const CON_MAX_TITLE_LENGTH = 300;                   // 受け付けるタイトル1件の長さの上限（文字数）
    const CON_MAX_CACHE_COUNT = 10000;                  // 保存する読みの件数の上限（超えたら今のリスト分だけ残す）

    // ---- 共通変数 ----
    let TOKENIZER_PROMISE = null;       // kuromoji の解析器（作ったら使い回す）

    MAIN_PROCESS_READING();

    // =========================================================
    // メイン処理
    // =========================================================

    // 入口。読みの要求の受信を登録する
    function MAIN_PROCESS_READING() {
        window.addEventListener("message", ON_READING_REQUEST);
    }

    // content.js からの読みの要求を受け、対応表を作って応答する
    // ページ側のスクリプトも同じ形で送れるため、受け取ったタイトルは型と量を確かめてから使う
    async function ON_READING_REQUEST(EVENT_OBJ) {
        const REQUEST_DATA = EVENT_OBJ.data;
        if (EVENT_OBJ.source !== window || !REQUEST_DATA) return;
        if (REQUEST_DATA.source !== CON_MESSAGE_SOURCE || REQUEST_DATA.type !== CON_REQUEST_TYPE) return;
        if (!Array.isArray(REQUEST_DATA.titles)) return;

        const RESPONSE_DATA = {
            source: CON_MESSAGE_SOURCE,
            type: CON_RESPONSE_TYPE,
            requestId: REQUEST_DATA.requestId,
            ok: true,
            readings: {},
        };
        try {
            RESPONSE_DATA.readings = await GET_READING_MAP(PICK_VALID_TITLES(REQUEST_DATA.titles));
        } catch (ERROR_OBJ) {
            console.warn("[WLS] 読みの付与に失敗しました", ERROR_OBJ);
            RESPONSE_DATA.ok = false;
            RESPONSE_DATA.readings = {};
            RESPONSE_DATA.error = String((ERROR_OBJ && ERROR_OBJ.message) || ERROR_OBJ);
        }
        window.postMessage(RESPONSE_DATA, location.origin);
    }

    // キャッシュを使い、新しいタイトルだけを解析して、要求されたタイトル分の { タイトル: 読み } を作る
    async function GET_READING_MAP(TITLE_LIST) {
        const CACHE_MAP = await LOAD_READING_CACHE();
        const NEW_TITLE_LIST = TITLE_LIST.filter(WK_TITLE_TEXT => !HAS_OWN_KEY(CACHE_MAP, WK_TITLE_TEXT));

        // 新しいタイトルがなければ辞書は読み込まない
        if (NEW_TITLE_LIST.length > 0) {
            const TOKENIZER_OBJ = await BUILD_TOKENIZER();
            for (const TITLE_TEXT of NEW_TITLE_LIST) {
                try {
                    CACHE_MAP[TITLE_TEXT] = TO_HIRAGANA_READING(TOKENIZER_OBJ, TITLE_TEXT);
                } catch (ERROR_OBJ) {
                    // 失敗したタイトルは保存も返却もしない（content.js 側で表記から読みを作る。次回もう一度解析する）
                    console.warn("[WLS] 読みを付けられなかったタイトルがあります", TITLE_TEXT, ERROR_OBJ);
                }
            }
            // リストから外れたタイトルの読みも残す（件数が上限を超えたときだけ整理する）
            await SAVE_READING_CACHE(TRIM_READING_CACHE(CACHE_MAP, TITLE_LIST));
        }

        const READING_MAP = Object.create(null);
        for (const TITLE_TEXT of TITLE_LIST) {
            if (HAS_OWN_KEY(CACHE_MAP, TITLE_TEXT)) READING_MAP[TITLE_TEXT] = CACHE_MAP[TITLE_TEXT];
        }
        return READING_MAP;
    }

    // =========================================================
    // サブモジュール
    // =========================================================

    // 受け取ったタイトル一覧から、空でない文字列で長すぎないものだけを、上限件数まで取り出す
    function PICK_VALID_TITLES(TITLE_LIST) {
        return TITLE_LIST
            .filter(WK_TITLE_TEXT => typeof WK_TITLE_TEXT === "string"
                && WK_TITLE_TEXT !== ""
                && WK_TITLE_TEXT.length <= CON_MAX_TITLE_LENGTH)
            .slice(0, CON_MAX_TITLE_COUNT);
    }

    // タイトルを形態素解析し、ひらがなの読みを作る
    function TO_HIRAGANA_READING(TOKENIZER_OBJ, TITLE_TEXT) {
        const NORMAL_TITLE_TEXT = TITLE_TEXT.normalize("NFKC").toLowerCase();
        const TOKEN_LIST = TOKENIZER_OBJ.tokenize(NORMAL_TITLE_TEXT);
        let READING_TEXT = "";
        for (const TOKEN_DATA of TOKEN_LIST) {
            // 読みのない語（英数字、辞書にない語）は表記をそのまま使う
            const HAS_READING = TOKEN_DATA.reading && TOKEN_DATA.reading !== "*";
            READING_TEXT += HAS_READING ? TOKEN_DATA.reading : TOKEN_DATA.surface_form;
        }
        return KATAKANA_TO_HIRAGANA(READING_TEXT);
    }

    // kuromoji の解析器を作る。2回目以降は作ったものを使い回す
    function BUILD_TOKENIZER() {
        if (!TOKENIZER_PROMISE) {
            const DICT_PATH_TEXT = chrome.runtime.getURL("dict/");
            TOKENIZER_PROMISE = new Promise((RESOLVE_FUNC, REJECT_FUNC) => {
                kuromoji.builder({ dicPath: DICT_PATH_TEXT }).build((ERROR_OBJ, TOKENIZER_OBJ) => {
                    if (ERROR_OBJ) REJECT_FUNC(ERROR_OBJ);
                    else RESOLVE_FUNC(TOKENIZER_OBJ);
                });
            }).catch(ERROR_OBJ => {
                // 失敗したら破棄して、次回にもう一度読み込めるようにする
                TOKENIZER_PROMISE = null;
                throw ERROR_OBJ;
            });
        }
        return TOKENIZER_PROMISE;
    }

    // 読みキャッシュを読む。値が文字列のものだけを使い、読めないときは空として続ける
    async function LOAD_READING_CACHE() {
        const CACHE_MAP = Object.create(null);
        try {
            const STORE_DATA = await chrome.storage.local.get(CON_READING_CACHE_KEY);
            const STORED_MAP = STORE_DATA[CON_READING_CACHE_KEY];
            if (STORED_MAP && typeof STORED_MAP === "object") {
                for (const [TITLE_TEXT, READING_TEXT] of Object.entries(STORED_MAP)) {
                    if (typeof READING_TEXT === "string") CACHE_MAP[TITLE_TEXT] = READING_TEXT;
                }
            }
        } catch (ERROR_OBJ) {
            console.warn("[WLS] 読みキャッシュを読めませんでした", ERROR_OBJ);
        }
        return CACHE_MAP;
    }

    // 件数が上限を超えていたら、今回のタイトル分だけを残したキャッシュを返す（超えていなければそのまま返す）
    function TRIM_READING_CACHE(CACHE_MAP, TITLE_LIST) {
        if (Object.keys(CACHE_MAP).length <= CON_MAX_CACHE_COUNT) return CACHE_MAP;
        const TRIMMED_MAP = Object.create(null);
        for (const TITLE_TEXT of TITLE_LIST) {
            if (HAS_OWN_KEY(CACHE_MAP, TITLE_TEXT)) TRIMMED_MAP[TITLE_TEXT] = CACHE_MAP[TITLE_TEXT];
        }
        return TRIMMED_MAP;
    }

    // 読みキャッシュを保存する。失敗しても続ける
    async function SAVE_READING_CACHE(CACHE_MAP) {
        try {
            await chrome.storage.local.set({ [CON_READING_CACHE_KEY]: { ...CACHE_MAP } });
        } catch (ERROR_OBJ) {
            console.warn("[WLS] 読みキャッシュを保存できませんでした", ERROR_OBJ);
        }
    }

    // カタカナ（ァ〜ヶ）をひらがなに変換する。長音「ー」はそのまま残す
    function KATAKANA_TO_HIRAGANA(SOURCE_TEXT) {
        return SOURCE_TEXT.replace(/[ァ-ヶ]/g,
            WK_KANA_CHAR => String.fromCharCode(WK_KANA_CHAR.charCodeAt(0) - 0x60));
    }

    // オブジェクトが自分自身のキーとして持っているか
    function HAS_OWN_KEY(TARGET_OBJ, KEY_TEXT) {
        return Object.prototype.hasOwnProperty.call(TARGET_OBJ, KEY_TEXT);
    }
})();
