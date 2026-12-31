import { useEffect, useMemo, useState } from "react";
import { formatEther, type Address, type Hash } from "viem";
import { publicLaunches, readLaunches, walletLaunches, type LaunchRecord, type PlatformLaunch } from "../lib/launchRegistry.ts";
import type { Activity } from "../lib/history.ts";
import type { Draft } from "../lib/issue.ts";
import type { Snapshot } from "../lib/spot.ts";
import { short, tokenUrl, useRead } from "./SpotShared.js";
import { Icon } from "./UI.js";
import "./Launch.css";

function useLaunchFeed(active: boolean, follow?: Hash) {
  const [rows, setRows] = useState<PlatformLaunch[]>();
  const [error, fail] = useState(false);
  const [version, refresh] = useState(0);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: number;
    async function load() {
      try {
        const launches = await publicLaunches(controller.signal);
        if (controller.signal.aborted) return;
        setRows(launches);
        fail(false);
        if (follow && launches.some((row) => row.tx.toLowerCase() === follow.toLowerCase())) return;
      } catch {
        if (controller.signal.aborted) return;
        fail(true);
      }
      timer = window.setTimeout(load, follow ? 10000 : 30000);
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [active, follow, version]);
  return { rows, error, retry: () => refresh((n) => n + 1) };
}

function LaunchLinks({ address }: { address: Address }) {
  const [note, say] = useState("");
  const path = tokenUrl(address);
  async function copy(share: boolean) {
    const value = share ? location.origin + location.pathname + path : address;
    try {
      await navigator.clipboard.writeText(value);
      say(share ? "已复制分享链接" : "已复制合约地址");
    } catch {
      say("请手动复制 " + value);
    }
  }
  return (
    <div className="launch-links">
      <div className="launch-contract">
        <code>{address}</code>
        <button type="button" aria-label="复制合约地址" onClick={() => void copy(false)}><Icon name="copy" /></button>
      </div>
      <div className="launch-tools">
        <a href={path}><Icon name="chart-line" />代币详情</a>
        <a className="cat-cta" href={path + "/buy"}>进入交易页 <Icon name="arrow-right" /></a>
        <button type="button" onClick={() => void copy(true)}><Icon name="share-2" />分享链接</button>
      </div>
      {note && <small role="status">{note}</small>}
    </div>
  );
}

function LaunchToken({ name, symbol, image }: { name?: string; symbol?: string; image?: string }) {
  const [broken, failed] = useState("");
  return (
    <div className="launch-token">
      {image && broken !== image ? (
        <img width={52} height={52} src={image} alt="代币图标" referrerPolicy="no-referrer" onError={() => failed(image)} />
      ) : <span><Icon name="rocket" size={24} /></span>}
      <div><bdi>{symbol || "代币已创建"}</bdi><small dir="auto">{name || "等待同步代币资料"}</small></div>
    </div>
  );
}

export function LaunchSuccess({ active, owner, address, receipt, submitted }: {
  active: boolean;
  owner: Address;
  address: Address;
  receipt: Activity;
  submitted?: Draft;
}) {
  const { rows, error, retry } = useLaunchFeed(active, receipt.hash);
  const row = rows?.find((r) => r.tx.toLowerCase() === receipt.hash.toLowerCase() &&
    r.address.toLowerCase() === address.toLowerCase() && r.creator.toLowerCase() === owner.toLowerCase());
  const [listed, markListed] = useState(false);
  const board = useRead<Snapshot>(active && row && !listed ? "markets" : "", 10000);
  useEffect(() => {
    if (board.data?.listings.some((r) => r.address.toLowerCase() === address.toLowerCase())) markListed(true);
  }, [board.data, address]);
  return (
    <div className="launch-success">
      <h2><Icon name="circle-check" size={20} />发行成功</h2>
      <LaunchToken symbol={row?.symbol ?? submitted?.symbol} name={row?.name ?? submitted?.name}
        image={row?.image ?? submitted?.logo} />
      <div className="launch-progress" role="status">
        <span><Icon name="check" />BSC 已确认</span>
        <span><Icon name={row ? "check" : "clock-3"} />{row ? "已收录至 0xcat" : "正在同步发行记录"}</span>
        <span><Icon name={listed ? "check" : "clock-3"} />{listed ? "已进入行情列表" : "等待行情索引"}</span>
      </div>
      {(error || board.error) && <button onClick={error ? retry : board.retry}>同步暂不可用，点击重试</button>}
      {!listed && <small>链上创建已完成。同步可能需要几分钟，可先打开详情，请勿重复发行。</small>}
      <small>公开创建者</small><code>{owner}</code>
      <a className="launch-tx" href={"https://bscscan.com/tx/" + receipt.hash} target="_blank" rel="noreferrer">
        <code>{receipt.hash}</code><Icon name="arrow-up-right" />
      </a>
      {receipt.networkFee && <small>实际网络费 {formatEther(BigInt(receipt.networkFee))} BNB</small>}
      <LaunchLinks address={address} />
    </div>
  );
}

export function MyLaunches({ account, activities }: { account: Address; activities: Activity[] }) {
  const { rows, error, retry } = useLaunchFeed(true);
  const { indexed, local } = useMemo(() => {
    let legacy: LaunchRecord[] = [];
    try {
      legacy = readLaunches(localStorage, account);
    } catch {
      // Public records are available even when browser storage is disabled.
    }
    return walletLaunches(rows ?? [], account, activities, legacy);
  }, [account, rows, activities]);
  return (
    <div className="cat-launches">
      <div className="cat-line">
        <h2><Icon name="rocket" />我的发行</h2>
        <button aria-label="刷新我的发行" onClick={retry}><Icon name="refresh-cw" /></button>
      </div>
      <p>当前地址 {short(account)} · 在本机筛选 0xcat 公开发行记录。使用同一钱包可跨设备查看。</p>
      {error ? <p role="alert">公开发行记录暂时无法更新，请稍后刷新。</p> : !rows ? (
        <small role="status">正在同步发行记录…</small>
      ) : !indexed.length && <small>该地址暂无已收录的发行。</small>}
      {indexed.map((row) => (
        <article className="launch-record" key={row.tx}>
          <div className="cat-line">
            <LaunchToken {...row} />
            <small>{row.source} · {new Date(row.launchedAt * 1000).toLocaleDateString("zh-CN")}</small>
          </div>
          <a href={"https://bscscan.com/tx/" + row.tx} target="_blank" rel="noreferrer">发行回执 {short(row.tx)} <Icon name="arrow-up-right" /></a>
          <LaunchLinks address={row.address} />
        </article>
      ))}
      {local.length > 0 && (
        <div className="launch-local">
          <h2>本地记录 · {local.length}</h2>
          <small>来自本机旧版记录或钱包活动，尚未匹配到平台收录记录。请在链上核对。</small>
          {local.map((row) => (
            <details key={row.tx}>
              <summary>{short(row.token)} · {row.source} · {new Date(row.time).toLocaleDateString("zh-CN")}</summary>
              <a href={"https://bscscan.com/tx/" + row.tx} target="_blank" rel="noreferrer">核对发行回执 <Icon name="arrow-up-right" /></a>
              <LaunchLinks address={row.token} />
            </details>
          ))}
        </div>
      )}
    </div>
  );
}
