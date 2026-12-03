// عناوين البرامج والمميزات (discriminators) لأحداث Anchor.
// المميز = أول 8 بايت من sha256("event:<Name>").

export const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const PUMP_AMM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
/** سلطة السك في pump.fun: تظهر في معاملات الإنشاء فقط (تم التحقق على معاملة حقيقية). */
export const PUMP_MINT_AUTHORITY = 'TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM';
export const WSOL = 'So11111111111111111111111111111111111111112';

export const DISC = {
  CreateEvent: [27, 114, 169, 77, 222, 235, 99, 118],
  TradeEvent: [189, 219, 127, 211, 78, 230, 97, 238],
  CompleteEvent: [95, 114, 97, 156, 212, 46, 152, 8],
  CompletePumpAmmMigrationEvent: [189, 233, 93, 185, 92, 148, 234, 148],
  BuyEvent: [103, 244, 82, 31, 44, 245, 119, 119],
  SellEvent: [62, 47, 55, 10, 165, 3, 220, 42],
  CreatePoolEvent: [177, 49, 12, 210, 160, 118, 167, 116],
};

/** وسم أحداث emit_cpi! في Anchor (للأحداث داخل التعليمات الداخلية). */
export const EVENT_IX_TAG = [228, 69, 165, 46, 81, 203, 154, 29];

export const discKey = (arr, off = 0) => {
  let s = '';
  for (let i = off; i < off + 8; i++) s += (arr[i] | 0).toString(16).padStart(2, '0');
  return s;
};

export const DISC_BY_KEY = new Map(Object.entries(DISC).map(([name, d]) => [discKey(d), name]));

/** أي حدث يُقبل من أي برنامج: الربط بالبرنامج ضروري لأن مميز الحدث يعتمد على الاسم فقط. */
export const EVENT_PROGRAM = {
  CreateEvent: PUMP,
  TradeEvent: PUMP,
  CompleteEvent: PUMP,
  CompletePumpAmmMigrationEvent: PUMP,
  BuyEvent: PUMP_AMM,
  SellEvent: PUMP_AMM,
  CreatePoolEvent: PUMP_AMM,
};

export const TOKEN_DECIMALS = 6;
export const SOL_DECIMALS = 9;
