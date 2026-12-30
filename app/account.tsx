"use client";
import { useState } from "react";
import { KeyRound, Mail } from "lucide-react";
import { LocalRecoverySettings } from "./local-recovery";

export default function Account({
  local,
  email,
  pending,
  recoveryEnabled,
}: {
  local: boolean;
  email?: string;
  pending?: string;
  recoveryEnabled?: boolean;
}) {
  const [mode, setMode] = useState<"email" | "password" | null>(null);
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const password = mode === "password";
  const [target, setTarget] = useState(pending);
  const [editing, setEditing] = useState(false);
  const [verified, markVerified] = useState<"current" | "new">();
  const checking = mode === "email" && target && !editing;
  return (
    <section className="paper account">
      <div className="between">
        <div>
          <h2>登录与安全</h2>
          <small>{local ? "本机密码登录" : email}</small>
        </div>
        <div className="row">
          {(["email", "password"] as const).map((k) =>
            local && k === "email" ? null : (
              <button
                type="button"
                key={k}
                disabled={busy}
                aria-expanded={mode === k}
                onClick={() => {
                  setNotice("");
                  setEditing(false);
                  setMode(mode === k ? null : k);
                }}
              >
                {k === "email" ? (
                  <>
                    <Mail />
                    修改邮箱
                  </>
                ) : (
                  <>
                    <KeyRound />
                    修改密码
                  </>
                )}
              </button>
            ),
          )}
        </div>
      </div>
      {target && !mode && (
        <p>等待验证新邮箱 {target}。点击「修改邮箱」继续。</p>
      )}
      {checking && (
        <div className="email-verification">
          <p className="verification-intro">
            请分别输入原邮箱和新邮箱收到的验证码。两边确认后才会更换登录邮箱。
          </p>
          <div className="verification-steps">
            {(["current", "new"] as const).map((side) => {
              const label = side === "current" ? "原邮箱" : "新邮箱";
              const address = side === "current" ? email : target;
              if (verified === side)
                return (
                  <div className="verified-email" key={side}>
                    <span className="verification-badge">✓</span>
                    <span>
                      <strong>{label}已验证</strong>
                      <small>{address}</small>
                    </span>
                  </div>
                );
              return (
                <form
                  key={side + target}
                  className="verify-email"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (busy) return;
                    const form = e.currentTarget;
                    const code = new FormData(form).get("code");
                    form.reset();
                    setNotice("");
                    setBusy(true);
                    try {
                      const r = await fetch("/api/v1/account/verify-email", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ side, code, target }),
                      });
                      const out = await r.json();
                      if (r.status === 401) {
                        location.replace("/login");
                        return;
                      }
                      if (!r.ok) {
                        setNotice(
                          r.status === 429
                            ? "验证过于频繁，请稍后再试。"
                            : r.status === 409
                              ? "邮箱变更请求已更新，请刷新页面。"
                              : out.error?.code === "invalid_email_code"
                                ? label +
                                  "验证码错误、已使用或已过期，请核对最新邮件。"
                                : "验证未完成，请稍后重试。",
                        );
                        return;
                      }
                      if (out.pending) {
                        markVerified(side);
                        setNotice("请继续验证另一个邮箱。");
                        return;
                      }
                      sessionStorage.removeItem("trend");
                      location.replace("/login?changed=email");
                    } catch {
                      setNotice("未收到验证结果，请刷新确认。");
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <label
                    className="verification-label"
                    htmlFor={"email-code-" + side}
                  >
                    <span className="verification-badge" aria-hidden="true">
                      {side === "current" ? "1" : "2"}
                    </span>
                    <span>
                      <strong>{label}验证码</strong>
                      <small>{address}</small>
                    </span>
                  </label>
                  <div className="verification-controls">
                    <input
                      id={"email-code-" + side}
                      type="text"
                      name="code"
                      required
                      autoComplete="one-time-code"
                      inputMode="numeric"
                      pattern="[0-9]{6,10}"
                      maxLength={10}
                      placeholder="输入验证码"
                      disabled={busy}
                    />
                    <button disabled={busy} className="green">
                      验证{label}
                    </button>
                  </div>
                </form>
              );
            })}
          </div>
          <small className="verification-help">
            如果邮件中只有确认链接，请按邮件提示在两个邮箱分别确认。
          </small>
          <button
            className="verification-resend"
            type="button"
            disabled={busy}
            onClick={() => {
              setEditing(true);
              setNotice("");
            }}
          >
            重新发送或更改地址
          </button>
        </div>
      )}
      {mode && !checking && (
        <form
          key={mode}
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            const form = e.currentTarget,
              data = new FormData(form);
            const next = String(data.get("next"));
            if (password && next !== data.get("repeat"))
              return setNotice("两次输入的新密码不一致");
            if (password && next !== next.trim())
              return setNotice("密码首尾不能有空格");
            setBusy(true);
            setNotice("");
            try {
              const response = await fetch("/api/v1/account", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  current: data.get("current"),
                  change: { [mode]: next },
                }),
              });
              const out = await response.json();
              if (!response.ok) {
                if (
                  response.status === 401 &&
                  out.error?.code !== "login_failed"
                ) {
                  location.replace("/login");
                  return;
                }
                setNotice(
                  response.status === 429
                    ? "请求过于频繁，请稍后再试。"
                    : (
                        {
                          login_failed: "当前密码不正确。",
                          same_password: "新密码需要与当前密码不同。",
                          same_email: "请填写不同的新邮箱。",
                        } as Record<string, string>
                      )[out.error?.code] ||
                        (password
                          ? "修改失败，请检查密码强度或稍后再试。"
                          : "修改失败，请检查邮箱地址或稍后再试。"),
                );
                return;
              }
              form.reset();
              if (out.pending) {
                setTarget(next.trim());
                markVerified(undefined);
                setEditing(false);
              } else {
                sessionStorage.removeItem("trend");
                location.replace("/login?changed=" + mode);
              }
            } catch {
              setNotice("未收到确认，请检查网络和登录状态。");
            } finally {
              setBusy(false);
            }
          }}
        >
          <p>
            {password
              ? "新密码至少 12 位。保存后所有设备都需要重新登录。"
              : "请确保新旧邮箱都能收信。验证完成前继续使用原邮箱登录。"}
          </p>
          {local && (
            <small>
              请保存新密码。修改后本机密码文件只保留校验值，无法再从文件查看密码。
            </small>
          )}
          <input
            type="hidden"
            name="username"
            autoComplete="username"
            value={email || "local"}
          />
          <div className="account-fields">
            <label>
              当前密码
              <input
                name="current"
                type="password"
                required
                autoComplete="current-password"
              />
            </label>
            <label>
              {password ? "新密码" : "新邮箱"}
              <input
                name="next"
                defaultValue={password ? "" : target}
                type={password ? "password" : "email"}
                required
                minLength={password ? 12 : undefined}
                maxLength={password ? 128 : 254}
                autoComplete={password ? "new-password" : "email"}
              />
            </label>
            {password && (
              <label>
                确认新密码
                <input
                  name="repeat"
                  type="password"
                  required
                  autoComplete="new-password"
                />
              </label>
            )}
          </div>
          <button disabled={busy} className="green">
            {busy ? "正在提交…" : password ? "保存新密码" : "发送验证邮件"}
          </button>
        </form>
      )}
      {notice && <p role="status">{notice}</p>}
      {local && typeof recoveryEnabled === "boolean" && (
        <LocalRecoverySettings enabled={recoveryEnabled} />
      )}
    </section>
  );
}
