# 上櫃股票收盤行情

資料由[證券櫃檯買賣中心](https://data.gov.tw/dataset/11371)提供，依[政府資料開放授權條款第 1 版](https://data.gov.tw/license)使用。

每週一至五台北時間 14:07、14:37、15:37、16:37、20:37 排程核對櫃買中心 OpenAPI 與 CSV。兩者的交易日期、代號、名稱、開盤及收盤價全數相符後，才更新 [tpex.json](https://raw.githubusercontent.com/tingchu0610/money-tpex/market-tpex/tpex.json)。未成交的價格欄位記為 0。休市、資料不全或來源不一致時保留上次通過核對的檔案，請以檔案內的交易日期為準。
