"use client";
import { useState } from "react";
import { KeyRound, Mail } from "lucide-react";

export default function Account({
  local,
  email,
  pending,
}: {
  local: boolean;
  email?: string;
  pending?: string;
}) {
  const [mode, setMode] = useState<"email" | "password" | null>(null);
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const password = mode === "password";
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
      {pending && !notice && <p>等待确认新邮箱 {pending}，请查看邮件。</p>}
      {mode && (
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
              setMode(null);
              if (out.pending)
                setNotice(
                  "邮箱变更已提交。请查看新旧邮箱，按邮件提示完成确认。确认前仍使用原邮箱登录。",
                );
              else {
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
              : "请确保新旧邮箱都能收信，按邮件提示完成确认。"}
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
            {busy ? "正在提交…" : password ? "保存新密码" : "提交邮箱变更"}
          </button>
        </form>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
