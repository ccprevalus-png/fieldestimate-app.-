// Shared auth helpers used by index.html, estimate.html, takeoff.html, proposal.html.

async function fe_requireAuth() {
  const res = await fetch("/api/auth/me");
  if (!res.ok) {
    window.location.href = "/login.html";
    return null;
  }
  return res.json();
}

async function fe_logout() {
  await fetch("/api/auth/logout", { method: "POST" });
  window.location.href = "/login.html";
}

function fe_renderAccountBadge(containerEl, me) {
  containerEl.innerHTML = `
    <span style="font-size:12px;color:var(--text-secondary);margin-right:4px">${me.company_name}</span>
    <button id="fe_logout_btn">Log out</button>
  `;
  document.getElementById("fe_logout_btn").addEventListener("click", fe_logout);
}
