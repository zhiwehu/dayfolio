"use client";
import { useState, type ReactNode } from "react";
import { ArrowLeft, Eye, EyeOff, Mail } from "lucide-react";

export default function Recovery({
  onBack,
  brand,
}: {
  onBack: () => void;
  brand: ReactNode;
}) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [visible, setVisible] = useState(false);
  async function request() {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const res = await fetch("/api/v1/password-recovery/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
        cache: "no-store",
      });
      if (!res.ok) {
        setNotice(
          res.status === 429
            ? "发送过于频繁，请稍后再试。"
            : "发送失败，请稍后重试。",
        );
        return;
      }
      setSent(true);
      setNotice("");
    } catch {
      setNotice("网络连接失败，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="paper recovery-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!sent) return request();
        if (busy) return;
        const f = new FormData(e.currentTarget);
        const password = String(f.get("password") || "");
        if (password !== f.get("repeat"))
          return setNotice("两次输入的新密码不一致。");
        if (password !== password.trim())
          return setNotice("密码首尾不能有空格。");
        setBusy(true);
        setNotice("");
        try {
          const res = await fetch("/api/v1/password-recovery/complete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              email: email.trim(),
              code: f.get("code"),
              password,
            }),
            cache: "no-store",
          });
          if (!res.ok) {
            const result = await res.json().catch(() => ({}));
            setNotice(
              res.status === 429
                ? "操作过于频繁，请稍后再试。"
                : result.error?.code === "invalid_recovery_code"
                  ? "验证码错误、过期或已使用，请核对最新邮件。"
                  : result.error?.code === "recovery_update_failed"
                    ? "密码未保存，请重新发送验证码，设置至少12位的新密码。"
                    : "重置未确认，请稍后尝试使用新密码登录或重新发送验证码。",
            );
            return;
          }
          e.currentTarget?.reset();
          location.replace("/login?changed=password");
        } catch {
          setNotice("未收到结果，请先尝试使用新密码登录。");
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="recovery-brand">
        {brand}
        <span>账户安全</span>
      </div>
      <div className="recovery-steps" aria-label="找回密码进度">
        <span
          aria-current={!sent ? "step" : undefined}
          className={!sent ? "current" : "complete"}
        >
          <i>{sent ? "✓" : "1"}</i> 获取验证码
        </span>
        <span aria-hidden="true" className="recovery-step-line" />
        <span
          aria-current={sent ? "step" : undefined}
          className={sent ? "current" : ""}
        >
          <i>2</i> 设置密码
        </span>
      </div>
      {!sent && (
        <div className="frontispiece recovery-art" aria-hidden="true" />
      )}
      <div className="recovery-heading">
        <h2>{sent ? "设置新密码" : "找回密码"}</h2>
        <p>
          {sent
            ? "填写邮件里的验证码，设置并保存新密码。"
            : "输入绑定邮箱，找回你的私人手账。"}
        </p>
      </div>
      {!sent ? (
        <label className="recovery-field">
          登录邮箱
          <input
            type="email"
            name="email"
            autoComplete="username"
            required
            maxLength={254}
            value={email}
            disabled={busy}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="请输入登录邮箱"
          />
        </label>
      ) : (
        <>
          <input
            type="hidden"
            name="email"
            value={email}
            autoComplete="username"
          />
          <div className="recovery-address">
            <Mail aria-hidden="true" />
            <span>
              <small>验证码接收邮箱</small>
              <strong>{email}</strong>
              <small>若已绑定账号，请查收验证邮件。</small>
            </span>
          </div>
          <label className="recovery-field">
            邮箱验证码
            <input
              type="text"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              pattern="[0-9]{6,10}"
              maxLength={10}
              disabled={busy}
              placeholder="输入邮件中的数字"
            />
          </label>
          <div className="recovery-field">
            <div className="recovery-field-heading">
              <label htmlFor="recovery-new-password">新密码</label>
              <button
                type="button"
                className="recovery-toggle"
                onClick={() => setVisible(!visible)}
                disabled={busy}
              >
                {visible ? (
                  <EyeOff aria-hidden="true" />
                ) : (
                  <Eye aria-hidden="true" />
                )}
                {visible ? "隐藏密码" : "显示密码"}
              </button>
            </div>
            <input
              id="recovery-new-password"
              name="password"
              type={visible ? "text" : "password"}
              autoComplete="new-password"
              required
              minLength={12}
              maxLength={128}
              disabled={busy}
              placeholder="至少 12 位"
            />
          </div>
          <label className="recovery-field">
            确认新密码
            <input
              name="repeat"
              type={visible ? "text" : "password"}
              autoComplete="new-password"
              required
              minLength={12}
              maxLength={128}
              disabled={busy}
              placeholder="再次输入新密码"
            />
          </label>
          <small className="recovery-hint">
            请先通过密码管理器保存新密码，完成后需重新登录。
          </small>
        </>
      )}
      {notice && (
        <p role="status" className="recovery-notice">
          {notice}
        </p>
      )}
      <button className="green" disabled={busy}>
        {busy ? "处理中…" : sent ? "重置密码" : "发送验证码"}
      </button>
      <div className="recovery-actions">
        {sent && (
          <button
            type="button"
            className="recovery-link"
            disabled={busy}
            onClick={() => {
              setSent(false);
              setVisible(false);
              setNotice("");
            }}
          >
            修改邮箱 / 重新发送
          </button>
        )}
        <button
          type="button"
          className="recovery-link"
          disabled={busy}
          onClick={onBack}
        >
          <ArrowLeft aria-hidden="true" /> 返回登录
        </button>
      </div>
    </form>
  );
}
