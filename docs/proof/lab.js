const byId = (id) => document.getElementById(id);
const buttons = [...document.querySelectorAll("[data-index]")];
const bilingual = [...document.querySelectorAll("[data-zh]")].map((n) => [
  n,
  n.textContent.trim(),
  n.dataset.zh,
]);
const messages = {
  loading: ["Loading the original proof…", "正在加载原始证明…"],
  ready: [
    "Verify the proof from the original OBSD reveal, then try a different recipient.",
    "先验证 OBSD 原始揭晓的证明，再换个接收地址试一次。",
  ],
  changed: [
    "One bit changed in the highlighted input. The original proof stays the same. Verify again to see the effect.",
    "高亮输入改动了一个二进制位。原始证明保持不变，再次验证即可查看结果。",
  ],
  busy: ["Checking the proof in your browser…", "正在浏览器中验证证明…"],
  pass: [
    "Verified. The proof matches this allowlist, token, nullifier and recipient.",
    "验证通过。证明与这份白名单、代币、防重复标识和接收地址匹配。",
  ],
  reject: [
    "Rejected. The original proof cannot authorize these changed inputs. Restore the original reveal to compare.",
    "验证未通过。改动后的输入无法复用原证明。切回原始揭晓即可对照。",
  ],
  unexpected: [
    "Unexpected result. Check the downloaded sample with the offline verifier.",
    "结果异常，请下载样本并使用离线脚本复核。",
  ],
  error: [
    "Verification unavailable. Reload to retry. No result was obtained.",
    "验证器暂不可用，请重新加载。此次未取得验证结果。",
  ],
};
let zh = navigator.language.startsWith("zh"),
  sample,
  current = -1,
  state = "loading";
function show(next) {
  state = next;
  const locked = next === "busy" || !sample;
  byId("result").dataset.state = next;
  byId("result").textContent = messages[next][Number(zh)];
  byId("run").disabled = locked;
  for (const b of buttons) b.disabled = locked;
}
function language() {
  document.documentElement.lang = zh ? "zh-CN" : "en";
  for (const [n, en, cn] of bilingual) n.textContent = zh ? cn : en;
  byId("lang").textContent = zh ? "EN" : "中文";
  show(state);
}
byId("lang").onclick = () => {
  zh = !zh;
  language();
};
language();
const inputs = () =>
  sample.signals.map((s, i) =>
    i === current ? (BigInt(s) ^ 1n).toString() : s,
  );
function choose(index) {
  current = index;
  for (const b of buttons)
    b.setAttribute("aria-pressed", String(+b.dataset.index === index));
  inputs().forEach((value, i) => {
    const el = byId("v" + i);
    const hex =
      "0x" +
      BigInt(value)
        .toString(16)
        .padStart(i === 1 || i === 3 ? 40 : 64, "0");
    el.title = hex;
    el.textContent = hex.slice(0, 8) + "…" + hex.slice(-7, -1);
    el.parentElement.classList.toggle("changed", index === i);
    const end = document.createElement(index === i ? "mark" : "span");
    end.textContent = hex.slice(-1);
    el.append(end);
  });
  show(index === -1 ? "ready" : "changed");
}
for (const b of buttons) b.onclick = () => choose(+b.dataset.index);
byId("run").onclick = () => {
  show("busy");
  let worker,
    timer,
    finished = false;
  function done(ok) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    worker?.terminate();
    if (typeof ok !== "boolean") show("error");
    else if (ok !== (current === -1)) show("unexpected");
    else show(ok ? "pass" : "reject");
  }
  try {
    worker = new Worker("verify.js");
    worker.onmessage = (e) => done(e.data);
    worker.onerror = worker.onmessageerror = () => done(null);
    timer = setTimeout(() => done(null), 25000);
    worker.postMessage({
      proof: sample.proof,
      vkey: sample.vkey,
      signals: inputs(),
    });
  } catch {
    done(null);
  }
};
const expectedTx = new URLSearchParams(location.search).get("reveal");
const sampleUrl =
  expectedTx && /^0x[0-9a-f]{64}$/.test(expectedTx)
    ? "sample.json?v=" + expectedTx.slice(2, 14)
    : "sample.json";
byId("download").hidden = true;
fetch(sampleUrl, { cache: "no-cache" })
  .then((r) => {
    if (!r.ok) throw Error();
    return r.json();
  })
  .then((data) => {
    if (
      (expectedTx !== null && data.txHash !== expectedTx) ||
      data.chainId !== 31337 ||
      data.symbol !== "OBSD" ||
      data.signals?.length !== 4 ||
      data.vkey?.nPublic !== 4
    )
      throw Error();
    sample = data;
    byId("download").href = sampleUrl;
    byId("download").hidden = false;
    byId("tx").textContent = sample.txHash;
    choose(-1);
  })
  .catch(() => {
    sample = null;
    show("error");
  });
