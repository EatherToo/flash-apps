import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { cloudApi, CloudApiError } from "../infrastructure/cloud-api";

function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (mode === "signup") {
        await cloudApi.signUp({
          name: name.trim() || email.split("@")[0]!,
          email: email.trim(),
          password,
          callbackURL: `${location.origin}/verify-email`,
        });
        setError("注册成功，请查收邮箱验证链接并完成验证后登录。");
      } else {
        await cloudApi.signIn({ email: email.trim(), password });
        navigate("/", { replace: true });
      }
    } catch (caught) {
      if (caught instanceof CloudApiError) {
        if (caught.status === 429)
          setError("请求过于频繁，请稍后再试。");
        else if (mode === "signup" && caught.status >= 400 && caught.status < 500)
          setError("注册失败：该邮箱可能不在允许注册名单中，或输入不符合要求。");
        else if (mode === "signup")
          setError(caught.message || "注册失败，请检查邮箱和密码。");
        else
          setError("邮箱或密码无效，或账号尚未完成邮箱验证。");
      } else {
        setError("请求失败，请稍后重试。");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="empty-state">
      <h1>{mode === "signup" ? "注册云端账号" : "登录 Flash 云端"}</h1>
      <p>应用、模型运行和文件都保存在云端。</p>
      <form onSubmit={submit} style={{ display: "grid", gap: 12, maxWidth: 340, margin: "24px auto" }}>
        {mode === "signup" && (
          <label>名称<input value={name} onChange={e => setName(e.target.value)} autoComplete="name" /></label>
        )}
        <label>邮箱<input type="email" required value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" /></label>
        <label>密码<input type="password" required minLength={8} value={password} onChange={e => setPassword(e.target.value)} autoComplete={mode === "signup" ? "new-password" : "current-password"} /></label>
        <button className="button primary" type="submit" disabled={busy}>{busy ? "请稍候…" : mode === "signup" ? "注册" : "登录"}</button>
      </form>
      {error && <p role="alert" className="inline-error">{error}</p>}
      <p>{mode === "signup" ? <Link to="/login">已有账号？登录</Link> : <Link to="/signup">没有账号？注册</Link>}</p>
    </main>
  );
}

export function LoginPage() {
  return <AuthForm mode="login" />;
}

export function SignUpPage() {
  return <AuthForm mode="signup" />;
}

export function VerifyEmailPage() {
  const [status, setStatus] = useState<"pending" | "success" | "failed">("success");
  const [message, setMessage] = useState("邮箱验证完成，请返回登录。");
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const error = params.get("error");
    if (error) {
      setStatus("failed");
      setMessage("邮箱验证失败或链接已过期，请重新注册或请求新的验证邮件。");
    }
  }, []);
  return (
    <main className="empty-state">
      <h1>邮箱验证</h1>
      <p role={status === "failed" ? "alert" : "status"} className={status === "failed" ? "inline-error" : undefined}>
        {message}
      </p>
      <p><Link to="/login">返回登录</Link></p>
    </main>
  );
}
