// Demo-mode sign-in only (preview build). Real sign-in is Azure App Service authentication.
const KEY = 'soh.demoUser';
let memory = null;

export function getDemoUser() {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    /* storage blocked */
  }
  return memory;
}

export function setDemoUser(user) {
  memory = user;
  try {
    if (user) sessionStorage.setItem(KEY, JSON.stringify(user));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* storage blocked – keep in memory */
  }
}
