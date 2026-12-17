# travel-ledger

出國記帳：一趟旅程一本帳本，多幣別、每本帳本自己的匯率、分類與付款方式、統計、匯出 Excel 與完整備份還原。

單一 `index.html`，透過 GitHub Pages 發佈：
https://alanchiangg.github.io/travel-ledger/

- **個人帳本的資料只存在使用者自己的手機**（localStorage），不會上傳；這個 repo 只有程式。
- **旅伴共用帳本**：資料存在建立者自己的 Google 試算表（`apps-script/Code.gs` 部署成網頁應用程式，設定步驟見 [apps-script/README.md](apps-script/README.md)）。每筆記下誰先付、分給誰，「結算」分頁算出最少次數的轉帳；試算表的「紀錄」分頁留下每次是誰、何時、改了什麼。旅伴用邀請連結加入，名字和頭貼選一次記在手機上。沒網路時先存手機，有網路自動上傳。
- 主畫面 App 和瀏覽器分頁的資料是分開的；刪掉主畫面圖示、換手機都會讓資料不見，請用「備份全部資料」匯出 JSON，換手機時用「從備份還原」。
- 匯率來自 open.er-api.com，記下來就固定在該帳本，可手動改成換錢時的匯率。
- 改了 `index.html` 記得把 `sw.js` 的 `VERSION` 加 1。
