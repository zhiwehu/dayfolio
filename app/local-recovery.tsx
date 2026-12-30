"use client";
import { useState, type ReactNode } from "react";
import { ArrowLeft, Copy, KeyRound, PawPrint } from "lucide-react";

export function RecoveryCodePanel({
  code,
  onDone,
}: {
  code: string;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="local-recovery-secret">
      <h2>
        <PawPrint aria-hidden="true" /> 收好你的恢复码
      </h2>
      <p>
        忘记本机密码时，可用它重设密码。只显示这一次，请保存在密码管理器或私密的纸质记录中，不要发送给任何智能体。
      </p>
      <code className="recovery-code" aria-label="一次性恢复码">
        {code}
      </code>
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(code);
            setCopied(true);
          } catch {
            setCopied(false);
          }
        }}
      >
        <Copy aria-hidden="true" /> 复制恢复码
      </button>
      {copied && <small role="status">已复制。请妥善保存。</small>}
      <button type="button" className="green" onClick={onDone}>
        保存好，继续
      </button>
    </div>
  );
}

export function LocalRecoverySettings({ enabled }: { enabled: boolean }) {
  const [active, setActive] = useState(false),
    [configured, setConfigured] = useState(enabled);
  const [code, setCode] = useState(""),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  return (
    <section className="local-recovery-settings">
      <h3>
        <KeyRound aria-hidden="true" /> 恢复码
      </h3>
      <p>
        {configured
          ? "已设置恢复码。重新生成后，旧码立即失效。"
          : "提前保存恢复码，忘记密码时即可在本机重设。未保存恢复码时无法通过此功能恢复。"}
      </p>
      {code ? (
        <RecoveryCodePanel
          code={code}
          onDone={() => {
            setCode("");
            setActive(false);
          }}
        />
      ) : active ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            const form = e.currentTarget,
              current = new FormData(form).get("current");
            setBusy(true);
            setNotice("");
            try {
              const r = await fetch("/api/v1/local-recovery/generate", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ current }),
                cache: "no-store",
              });
              const out = await r.json();
              if (!r.ok) {
                if (r.status === 401 && out.error?.code !== "login_failed") {
                  location.replace("/login");
                  return;
                }
                setNotice(
                  out.error?.code === "login_failed"
                    ? "当前密码不正确。"
                    : r.status === 429
                      ? "操作过于频繁，请稍后再试。"
                      : "生成未确认，请稍后重新生成。",
                );
                return;
              }
              if (typeof out.recovery_code !== "string")
                throw Error("no confirmation");
              form.reset();
              setConfigured(true);
              setCode(out.recovery_code);
            } catch {
              setNotice("生成未确认，请重新生成后保存最新恢复码。");
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            当前密码
            <input
              name="current"
              type="password"
              required
              maxLength={128}
              autoComplete="current-password"
            />
          </label>
          <button type="submit" disabled={busy} className="green">
            {busy ? "正在生成…" : "确认并生成恢复码"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setActive(false);
              setNotice("");
            }}
          >
            取消
          </button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => {
            setActive(true);
            setNotice("");
          }}
        >
          {configured ? "重新生成恢复码" : "设置恢复码"}
        </button>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}

export function LocalPasswordRecovery({
  brand,
  onBack,
}: {
  brand: ReactNode;
  onBack: () => void;
}) {
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  return (
    <form
      className="paper recovery-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const form = e.currentTarget,
          data = new FormData(form),
          password = String(data.get("password") || "");
        if (password !== data.get("repeat"))
          return setNotice("两次输入的新密码不一致。");
        if (password !== password.trim())
          return setNotice("密码首尾不能有空格。");
        setBusy(true);
        setNotice("");
        try {
          const r = await fetch("/api/v1/local-recovery/complete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: data.get("code"), password }),
            cache: "no-store",
          });
          const result = await r.json().catch(() => ({}));
          if (!r.ok || result?.ok !== true) {
            setNotice(
              r.status === 429
                ? "尝试次数过多，请等待 15 分钟后再试。"
                : result.error?.code === "local_recovery_unavailable"
                  ? "没有可用的恢复码。无法通过此功能恢复，请保留原手账数据，不要删除。"
                  : result.error?.code === "invalid_local_recovery_code"
                    ? "恢复码不正确，请核对保存的最新恢复码。"
                    : "重置未确认，请先尝试使用新密码登录。",
            );
            return;
          }
          form.reset();
          sessionStorage.removeItem("trend");
          location.replace("/login?changed=recovery");
        } catch {
          setNotice("未收到重置确认，请先尝试使用新密码登录。");
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="recovery-brand">
        {brand}
        <span>本机密码</span>
      </div>
      <div className="recovery-heading">
        <h2>找回密码</h2>
        <p>
          使用你之前保存的恢复码设置新密码。手账内容不会被删除，但原登录会话和智能体连接将失效，需要重新登录和授权。恢复码使用一次后失效。
        </p>
      </div>
      <label className="recovery-field">
        恢复码
        <input
          type="password"
          name="code"
          maxLength={100}
          required
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="characters"
          placeholder="DF-…"
        />
      </label>
      <label className="recovery-field">
        新密码
        <input
          name="password"
          type="password"
          minLength={12}
          maxLength={128}
          required
          autoComplete="new-password"
        />
      </label>
      <label className="recovery-field">
        确认新密码
        <input
          name="repeat"
          type="password"
          minLength={12}
          maxLength={128}
          required
          autoComplete="new-password"
        />
      </label>
      <small>新密码至少 12 位；完成后请登录并重新设置恢复码。</small>
      {notice && (
        <p role="alert" className="recovery-notice">
          {notice}
        </p>
      )}
      <button className="green" disabled={busy}>
        {busy ? "正在重置…" : "重置本机密码"}
      </button>
      <button
        type="button"
        className="recovery-link"
        disabled={busy}
        onClick={onBack}
      >
        <ArrowLeft aria-hidden="true" /> 返回登录
      </button>
    </form>
  );
}
