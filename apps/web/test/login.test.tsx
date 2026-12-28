import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Spot } from "../src/Spot.tsx";
import { LoginDialog } from "../src/components/LoginDialog.tsx";
import { OrderPanel } from "../src/components/OrderPanel.tsx";
import { TradingAccount } from "../src/components/TradingAccount.tsx";

it.each(["#/", "#/issue", "#/watch", "#/wallet", "#/bsc/0x1111111111111111111111111111111111111111"])(
  "shows only one login trigger on %s",
  (hash) => {
    const html = renderToStaticMarkup(<Spot hash={hash} />);
    expect(html.match(/<button[^>]*>登录<\/button>/g)).toHaveLength(1);
    expect(html).not.toMatch(/<dialog|连接浏览器钱包|选择账户钱包|邮箱登录|使用账户钱包|连接钱包/);
  },
);
it("keeps the trade panel free of separate account buttons", () => {
  const html = renderToStaticMarkup(
    <TradingAccount>
      <OrderPanel
        token="0x1111111111111111111111111111111111111111"
        symbol="TEST"
        source="Classic"
        venue="Classic"
        buy
        input="0.1"
        valid
        change={() => {}}
      />
    </TradingAccount>,
  );
  expect(html).not.toMatch(/<button|href=/);
  expect(html).toContain("右上角");
});
it("presents configured methods only inside the picker", () => {
  const picker = (email?: () => void) =>
    renderToStaticMarkup(
      <TradingAccount>
        <LoginDialog start={email} close={() => {}} loading={false} />
      </TradingAccount>,
    );
  expect(picker(() => {})).toContain("邮箱登录");
  expect(picker(() => {})).toContain("钱包登录");
  expect(picker()).not.toContain("邮箱登录");
  expect(picker()).toContain("暂时只能浏览市场");
  expect(picker()).not.toContain("钱包登录");
});
