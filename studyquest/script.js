const API_URL = "https://script.google.com/macros/s/AKfycbzfKa-9E9tdy5Z_5NZZPaWCDwt731p4kbuoJrni0qhK4vnHHlHKBI9L854yn-V63hYkIg/exec";
const STORAGE_KEY = "studyquestAuth";
const LAST_ACTIVE_KEY = "studyquestLastActive";
const AUTO_LOGOUT_MS = 30 * 60 * 1000;

const page = document.body.dataset.page;

function getSession() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function saveSession(session) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  localStorage.setItem(LAST_ACTIVE_KEY, String(Date.now()));
}

function clearSession() {
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(LAST_ACTIVE_KEY);
}

function touchActivity() {
  localStorage.setItem(LAST_ACTIVE_KEY, String(Date.now()));
}

function hashPassword(password) {
  const enc = new TextEncoder().encode(password);
  return crypto.subtle.digest("SHA-256", enc).then((buf) => {
    return Array.from(new Uint8Array(buf))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  });
}

async function apiRequest(action, payload = {}, allowAnonymous = false) {
  const session = getSession();
  if (!allowAnonymous && (!session || !session.token)) {
    throw new Error("Missing token");
  }

  const body = {
    action,
    ...payload,
    token: session?.token || payload.token,
    requesterRole: session?.role,
    requesterId: session?.userId
  };

  const res = await fetch(API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const data = await res.json();
  if (!data.success) {
    throw new Error(data.message || "API rejected request");
  }

  touchActivity();
  return data;
}

function redirectToRole(role) {
  const map = {
    student: "student.html",
    teacher: "teacher.html",
    admin: "admin.html"
  };
  const next = map[(role || "").toLowerCase()];
  if (!next) {
    throw new Error("Unknown role");
  }
  window.location.href = next;
}

function setupAutoLogout() {
  const events = ["click", "keydown", "mousemove", "touchstart"];
  events.forEach((event) => document.addEventListener(event, touchActivity, { passive: true }));

  setInterval(() => {
    const last = Number(localStorage.getItem(LAST_ACTIVE_KEY) || 0);
    if (!last) return;
    if (Date.now() - last > AUTO_LOGOUT_MS) {
      logout(true);
    }
  }, 20_000);
}

async function logout(redirectToLogin = true) {
  try {
    await apiRequest("logout", {}, false);
  } catch {
    // Ignore network/API logout errors; local logout still applies.
  }
  clearSession();
  if (redirectToLogin) {
    window.location.href = "index.html";
  }
}

async function requireAuth(expectedRole) {
  const session = getSession();
  if (!session?.token) {
    window.location.href = "index.html";
    return null;
  }

  try {
    const verify = await apiRequest("verifyToken", { expectedRole });
    const normalizedRole = (verify.role || session.role || "").toLowerCase();
    if (expectedRole && normalizedRole !== expectedRole.toLowerCase()) {
      throw new Error("Unauthorized role");
    }

    const freshSession = {
      ...session,
      role: normalizedRole,
      name: verify.name || session.name,
      userId: verify.userId || session.userId
    };
    saveSession(freshSession);
    return freshSession;
  } catch {
    clearSession();
    window.location.href = "index.html";
    return null;
  }
}

function setWelcome(name) {
  const el = document.getElementById("welcomeName");
  if (el) el.textContent = name ? `Welcome, ${name}` : "";
}

async function initLogin() {
  const session = getSession();
  if (session?.token) {
    try {
      const verify = await apiRequest("verifyToken", {}, false);
      redirectToRole(verify.role || session.role);
      return;
    } catch {
      clearSession();
    }
  }

  const form = document.getElementById("loginForm");
  const msg = document.getElementById("loginMessage");

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    msg.textContent = "Signing in...";

    const userId = form.userId.value.trim();
    const password = form.password.value;

    try {
      const passwordHash = await hashPassword(password);
      const data = await apiRequest(
        "login",
        { userId, passwordHash },
        true
      );

      saveSession({
        token: data.token,
        role: (data.role || "").toLowerCase(),
        name: data.name,
        userId: data.userId || userId
      });

      redirectToRole(data.role);
    } catch (err) {
      msg.textContent = `Login failed: ${err.message}`;
    }
  });
}

function renderTaskItem(task, includeAction = false) {
  const status = (task.Status || task.status || "Pending").toLowerCase();
  const isDone = status === "complete" || status === "completed";
  return `
    <article class="item">
      <div class="item-row">
        <strong>${task.Title || task.title}</strong>
        <span class="status ${isDone ? "complete" : "pending"}">${isDone ? "Complete" : "Pending"}</span>
      </div>
      <div class="item-row">
        <small>Task ID: ${task.TaskID || task.taskId} · Student: ${task.StudentID || task.studentId || "-"}</small>
        <strong>${Number(task.Points || task.points || 0)} pts</strong>
      </div>
      ${includeAction && !isDone ? `<button class="btn btn-success" data-complete-id="${task.TaskID || task.taskId}">Mark Complete</button>` : ""}
    </article>
  `;
}

async function initStudent() {
  const session = await requireAuth("student");
  if (!session) return;

  setWelcome(session.name);
  document.getElementById("logoutBtn")?.addEventListener("click", () => logout(true));

  const tasksEl = document.getElementById("studentTasks");
  const pointsEl = document.getElementById("totalPoints");

  async function load() {
    const data = await apiRequest("getStudentDashboard", { studentId: session.userId });
    pointsEl.textContent = String(data.totalPoints ?? 0);
    const tasks = data.tasks || [];
    tasksEl.innerHTML = tasks.length
      ? tasks.map((task) => renderTaskItem(task, true)).join("")
      : "<p class='item'>No tasks assigned yet.</p>";
  }

  tasksEl.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-complete-id]");
    if (!btn) return;
    const taskId = btn.dataset.completeId;
    try {
      await apiRequest("markTaskComplete", { taskId });
      await load();
    } catch (err) {
      alert(`Could not mark complete: ${err.message}`);
    }
  });

  await load();
}

async function initTeacher() {
  const session = await requireAuth("teacher");
  if (!session) return;

  setWelcome(session.name);
  document.getElementById("logoutBtn")?.addEventListener("click", () => logout(true));

  const form = document.getElementById("assignTaskForm");
  const listEl = document.getElementById("allTasks");
  const msg = document.getElementById("teacherMessage");

  async function loadTasks() {
    const data = await apiRequest("getAllTasks");
    const tasks = data.tasks || [];
    listEl.innerHTML = tasks.length
      ? tasks.map((task) => renderTaskItem(task, false)).join("")
      : "<p class='item'>No tasks found.</p>";
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    msg.textContent = "Saving...";

    try {
      await apiRequest("createTask", {
        studentId: form.studentId.value.trim(),
        title: form.taskTitle.value.trim(),
        points: Number(form.taskPoints.value)
      });
      form.reset();
      msg.textContent = "Task created.";
      await loadTasks();
    } catch (err) {
      msg.textContent = `Failed: ${err.message}`;
    }
  });

  await loadTasks();
}

function renderUserItem(user, type) {
  return `
    <article class="item">
      <div class="item-row">
        <strong>${user.Name || user.name}</strong>
        <span>${type === "student" ? (user.StudentID || user.id) : (user.TeacherID || user.id)}</span>
      </div>
      <small>Status: ${(String(user.Active ?? user.active) === "false") ? "Inactive" : "Active"}</small>
    </article>
  `;
}

async function initAdmin() {
  const session = await requireAuth("admin");
  if (!session) return;

  setWelcome(session.name);
  document.getElementById("logoutBtn")?.addEventListener("click", () => logout(true));

  const studentForm = document.getElementById("studentForm");
  const teacherForm = document.getElementById("teacherForm");
  const msg = document.getElementById("adminMessage");
  const studentList = document.getElementById("studentUsers");
  const teacherList = document.getElementById("teacherUsers");

  async function loadUsers() {
    const [students, teachers] = await Promise.all([
      apiRequest("getStudents"),
      apiRequest("getTeachers")
    ]);

    studentList.innerHTML = (students.users || []).map((u) => renderUserItem(u, "student")).join("") || "<p class='item'>No students.</p>";
    teacherList.innerHTML = (teachers.users || []).map((u) => renderUserItem(u, "teacher")).join("") || "<p class='item'>No teachers.</p>";
  }

  async function upsertUser(type, form) {
    const id = form.id.value.trim();
    const name = form.name.value.trim();
    const password = form.password.value;
    const active = form.active.value === "true";

    const payload = { type, id, name, active };
    if (password) payload.passwordHash = await hashPassword(password);

    await apiRequest("upsertUser", payload);
  }

  async function deleteUser(type, form) {
    const id = form.id.value.trim();
    if (!id) throw new Error("ID is required to delete");
    await apiRequest("deleteUser", { type, id });
  }

  studentForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await upsertUser("student", studentForm);
      msg.textContent = "Student saved.";
      await loadUsers();
    } catch (err) {
      msg.textContent = `Student error: ${err.message}`;
    }
  });

  teacherForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await upsertUser("teacher", teacherForm);
      msg.textContent = "Teacher saved.";
      await loadUsers();
    } catch (err) {
      msg.textContent = `Teacher error: ${err.message}`;
    }
  });

  document.querySelectorAll("button[data-op='delete']").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const form = btn.closest("form");
      const type = form.id === "studentForm" ? "student" : "teacher";
      try {
        await deleteUser(type, form);
        msg.textContent = `${type} deleted.`;
        await loadUsers();
      } catch (err) {
        msg.textContent = `Delete failed: ${err.message}`;
      }
    });
  });

  await loadUsers();
}

async function initLeaderboard() {
  const list = document.getElementById("leaderboard");
  try {
    const data = await apiRequest("getLeaderboard", {}, true);
    const students = (data.students || []).sort((a, b) => Number(b.TotalPoints || b.totalPoints || 0) - Number(a.TotalPoints || a.totalPoints || 0));

    list.innerHTML = students.length
      ? students.map((s, i) => `
        <article class="item">
          <div class="item-row">
            <strong>#${i + 1} ${s.Name || s.name}</strong>
            <strong>${Number(s.TotalPoints || s.totalPoints || 0)} pts</strong>
          </div>
          <small>ID: ${s.StudentID || s.id}</small>
        </article>
      `).join("")
      : "<p class='item'>No leaderboard data yet.</p>";
  } catch (err) {
    list.innerHTML = `<p class='item'>Could not load leaderboard: ${err.message}</p>`;
  }
}

setupAutoLogout();

if (page === "login") initLogin();
if (page === "student") initStudent();
if (page === "teacher") initTeacher();
if (page === "admin") initAdmin();
if (page === "leaderboard") initLeaderboard();
