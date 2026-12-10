(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var cfg = window.FLIPSHELF || {};
  var view = $("view");   // current page container (replaced on every route)
  var MAX_PAGES = 120;
  var BUCKET = "magazines";

  if (!cfg.SUPABASE_URL || /YOUR-PROJECT/.test(cfg.SUPABASE_URL)) {
    view.textContent = "Setup needed: open config.js and paste your Supabase URL and anon key (see README.md).";
    return;
  }
  var sb = supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
  pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

  var user = null;       // auth user
  var me = null;         // profile row {role,status,...}
  var cats = [];         // categories
  function isAdmin() { return !!(me && me.role === "admin" && me.status === "approved"); }
  function isApproved() { return !!(me && me.status === "approved"); }

  // ---------- helpers ----------
  function el(tag, props, kids) {
    var n = document.createElement(tag);
    if (props) Object.keys(props).forEach(function (k) {
      if (k === "text") n.textContent = props[k];
      else if (k === "class") n.className = props[k];
      else if (k.indexOf("on") === 0) n.addEventListener(k.slice(2), props[k]);
      else n.setAttribute(k, props[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }
  function url(path) { return sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl; }
  var toastT;
  function toast(msg) {
    var t = $("toast"); t.textContent = msg; t.classList.add("on");
    clearTimeout(toastT); toastT = setTimeout(function () { t.classList.remove("on"); }, 2800);
  }
  function uuid() { return (crypto.randomUUID && crypto.randomUUID()) || ("id" + Date.now() + Math.random().toString(16).slice(2)); }
  function base() { return location.origin + location.pathname; }
  function shareLink(id) { return base() + "#/m/" + id; }
  function embedCode(id) {
    return '<iframe src="' + base() + '#/embed/' + id + '" width="100%" height="600" style="border:0" allowfullscreen loading="lazy"></iframe>';
  }
  function copy(text, okMsg) {
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { toast(okMsg || "Copied"); }, function () { toast(text); });
    else toast(text);
  }
  // two-click delete (native confirm dialogs are avoided)
  function confirmButton(label, fn, cls) {
    var armed = false, t;
    var b = el("button", { class: "btn " + (cls || "ghost"), text: label });
    b.addEventListener("click", function () {
      if (!armed) { armed = true; b.textContent = "Really?"; b.classList.add("danger"); t = setTimeout(reset, 3500); return; }
      clearTimeout(t); reset(); fn();
    });
    function reset() { armed = false; b.textContent = label; b.classList.remove("danger"); }
    return b;
  }
  async function loadCats() {
    var r = await sb.from("categories").select("*").order("name");
    cats = r.data || [];
  }
  function catName(id) { var c = cats.find(function (x) { return x.id === id; }); return c ? c.name : ""; }
  async function loadProfile() {
    me = null;
    if (!user) return;
    var r = await sb.from("profiles").select("*").eq("id", user.id).maybeSingle();
    me = r.data || null;
  }
  function paintNav() {
    $("authBtn").textContent = user ? "Sign out" : "Sign in";
    $("navAdmin").hidden = !isAdmin();
    refreshBadge();
  }
  // Admin tab badge: pending sign-ups + open reports
  async function refreshBadge() {
    var a = $("navAdmin");
    if (!isAdmin()) return;
    var p = await sb.from("profiles").select("id", { count: "exact", head: true }).eq("status", "pending");
    var r = await sb.from("reports").select("id", { count: "exact", head: true }).eq("status", "open");
    var np = p.count || 0, nr = r.count || 0, n = np + nr;
    a.textContent = "Admin";
    if (n) {
      a.appendChild(el("span", { class: "badge", text: String(n) }));
      a.title = np + " waiting for approval, " + nr + " open report" + (nr === 1 ? "" : "s");
    } else a.removeAttribute("title");
  }
  async function removeMagazine(m) {
    var d = await sb.from("magazines").delete().eq("id", m.id);
    if (d.error) { toast(d.error.message); return false; }
    await sb.storage.from(BUCKET).remove([m.pdf_path, m.cover_path].concat(m.image_paths || []).filter(Boolean));
    return true;
  }

  // ---------- auth ----------
  var dlg = $("authDlg"), mode = "in";
  function setMode(m) {
    mode = m;
    $("authTitle").textContent = m === "in" ? "Sign in" : "Create account";
    $("authSubmit").textContent = m === "in" ? "Sign in" : "Sign up";
    $("nameRow").hidden = m === "in";
    $("authPass").autocomplete = m === "in" ? "current-password" : "new-password";
    $("authSwap").textContent = m === "in" ? "New here? Create an account" : "Have an account? Sign in";
    $("authErr").textContent = "";
  }
  function openAuth(m) { setMode(m || "in"); if (!dlg.open) dlg.showModal(); }
  $("authSwap").addEventListener("click", function (e) { e.preventDefault(); setMode(mode === "in" ? "up" : "in"); });
  $("authCancel").addEventListener("click", function () { dlg.close(); });
  $("authForm").addEventListener("submit", async function (e) {
    e.preventDefault();
    var email = $("authEmail").value.trim(), pass = $("authPass").value;
    $("authErr").textContent = "";
    $("authSubmit").disabled = true;
    try {
      if (mode === "in") {
        var r = await sb.auth.signInWithPassword({ email: email, password: pass });
        if (r.error) throw r.error;
        dlg.close();
      } else {
        var name = $("authName").value.trim() || email.split("@")[0];
        var s = await sb.auth.signUp({ email: email, password: pass, options: { data: { display_name: name } } });
        if (s.error) throw s.error;
        dlg.close();
        toast(s.data.session ? "Account created. An admin needs to approve it before you can upload." : "Check your email to confirm your account, then sign in.");
      }
    } catch (err) { $("authErr").textContent = err.message || "Something went wrong."; }
    $("authSubmit").disabled = false;
  });
  $("authBtn").addEventListener("click", async function () {
    if (user) { await sb.auth.signOut(); toast("Signed out"); } else openAuth("in");
  });
  sb.auth.onAuthStateChange(function (event, session) {
    if (event === "INITIAL_SESSION") return;
    var had = user && user.id;
    user = session ? session.user : null;
    if ((user && user.id) === had) return;
    // defer: don't call Supabase from inside this callback
    setTimeout(async function () { await loadProfile(); paintNav(); route(); }, 0);
  });

  // ---------- router ----------
  function route() {
    var h = location.hash || "#/";
    var parts = h.replace(/^#\/?/, "").split("/");
    document.body.classList.toggle("embed", parts[0] === "embed");
    refreshBadge();
    document.querySelectorAll("nav a").forEach(function (a) { a.classList.remove("on"); });
    if (parts[0] === "embed" && parts[1]) { openMagazineById(parts[1], true); return; }
    if (parts[0] === "m" && parts[1]) { openMagazineById(parts[1], false); return; }
    closeReader(true);
    view = el("div");
    $("view").textContent = "";
    $("view").appendChild(view);
    if (parts[0] === "mine") { $("navMine").classList.add("on"); renderMine(); }
    else if (parts[0] === "admin") { $("navAdmin").classList.add("on"); renderAdmin(); }
    else { $("navBrowse").classList.add("on"); renderBrowse(); }
  }
  window.addEventListener("hashchange", route);

  // ---------- cards ----------
  function card(m) {
    var sub = m.owner_name + " · " + m.pages + " pages";
    var cn = catName(m.category_id);
    return el("a", { class: "mag", href: "#/m/" + m.id }, [
      el("div", { class: "cover" }, [el("img", { src: url(m.cover_path), alt: "", loading: "lazy" })]),
      el("h3", { text: m.title }),
      el("p", { text: cn ? cn + " · " + sub : sub })
    ]);
  }

  // ---------- browse ----------
  var browseQuery = "", browseCat = 0;
  async function renderBrowse() {
    var v = view;
    v.textContent = "";
    if (!cats.length) await loadCats();
    var search = el("input", { class: "search", type: "search", placeholder: "Search magazines…", "aria-label": "Search magazines" });
    search.value = browseQuery;
    var grid = el("div", { class: "shelf" });
    var chips = el("div", { class: "chips" });
    function paintChips() {
      chips.textContent = "";
      [{ id: 0, name: "All" }].concat(cats).forEach(function (c) {
        chips.appendChild(el("button", { class: "chip" + (browseCat === c.id ? " on" : ""), text: c.name, onclick: function () { browseCat = c.id; paintChips(); load(); } }));
      });
    }
    v.appendChild(el("h1", { text: "Read something" }));
    v.appendChild(el("p", { class: "lead", text: "PDFs published as page-turning magazines." }));
    v.appendChild(search); v.appendChild(chips); v.appendChild(grid);
    paintChips();
    var timer;
    search.addEventListener("input", function () { browseQuery = search.value.trim(); clearTimeout(timer); timer = setTimeout(load, 250); });
    async function load() {
      var q = sb.from("magazines").select("*").eq("visibility", "public").order("created_at", { ascending: false }).limit(60);
      if (browseQuery) q = q.ilike("title", "%" + browseQuery.replace(/[%_]/g, "") + "%");
      if (browseCat) q = q.eq("category_id", browseCat);
      var r = await q;
      grid.textContent = "";
      if (r.error) { grid.style.display = "block"; grid.appendChild(el("div", { class: "empty", text: "Couldn’t load magazines: " + r.error.message })); return; }
      if (!r.data.length) {
        grid.style.display = "block";
        var filtered = browseQuery || browseCat;
        grid.appendChild(el("div", { class: "empty" }, [el("b", { text: filtered ? "No matches" : "Nothing here yet" }),
          document.createTextNode(filtered ? "Try a different search or category." : "Sign in and upload the first PDF from My magazines.")]));
        return;
      }
      grid.style.display = "";
      r.data.forEach(function (m) { grid.appendChild(card(m)); });
    }
    load();
  }

  // ---------- my magazines ----------
  async function renderMine() {
    var v = view;
    v.textContent = "";
    v.appendChild(el("h1", { text: "My magazines" }));
    if (!user) {
      v.appendChild(el("div", { class: "empty" }, [el("b", { text: "Sign in to upload" }),
        el("button", { class: "btn", text: "Sign in or create account", onclick: function () { openAuth("up"); } })]));
      return;
    }
    if (!cats.length) await loadCats();
    if (!me) await loadProfile();
    var list = el("div");
    if (!isApproved()) {
      v.appendChild(el("div", { class: "notice" }, [
        el("b", { text: me && me.status === "suspended" ? "Your account is suspended." : "Your account is waiting for approval." }),
        el("div", { text: me && me.status === "suspended" ? "You can still read magazines, but you can’t upload." : "You can read everything now. Uploading unlocks once an admin approves you." })
      ]));
    } else {
      var kindSel = el("select", null, [el("option", { value: "pdf", text: "A PDF file" }), el("option", { value: "images", text: "A set of images (JPG, PNG, WebP)" })]);
      var file = el("input", { type: "file", accept: "application/pdf" });
      var imgIn = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp", multiple: "multiple" });
      var imgList = el("div", { class: "imglist" });
      var pdfLabel = el("label", { text: "PDF file (up to 50 MB)" }, [file]);
      var imgBox = el("div", null, [
        el("label", { text: "Images: pick them all at once, then put them in order. The first one is the cover." }, [imgIn]),
        imgList
      ]);
      imgBox.style.display = "none";
      var picked = [];
      function paintImgs() {
        imgList.textContent = "";
        picked.forEach(function (f, i) {
          function mv(d) { return function () { var t = picked[i]; picked[i] = picked[i + d]; picked[i + d] = t; paintImgs(); }; }
          imgList.appendChild(el("div", { class: "imgrow" }, [
            el("span", { text: (i + 1) + ". " + f.name }),
            el("span", { class: "acts" }, [
              i > 0 ? el("button", { type: "button", class: "btn ghost", text: "↑", "aria-label": "Move earlier", onclick: mv(-1) }) : null,
              i < picked.length - 1 ? el("button", { type: "button", class: "btn ghost", text: "↓", "aria-label": "Move later", onclick: mv(1) }) : null,
              el("button", { type: "button", class: "btn ghost", text: "✕", "aria-label": "Remove", onclick: function () { picked.splice(i, 1); paintImgs(); } })
            ])
          ]));
        });
      }
      imgIn.addEventListener("change", function () {
        picked = Array.from(imgIn.files).sort(function (x, y) { return x.name.localeCompare(y.name, undefined, { numeric: true }); });
        if (picked.length && !title.value) title.value = picked[0].name.replace(/\.[^.]+$/, "").replace(/[_-]?\d+$/, "").replace(/[_-]+/g, " ").trim();
        paintImgs();
      });
      kindSel.addEventListener("change", function () {
        pdfLabel.style.display = kindSel.value === "pdf" ? "" : "none";
        imgBox.style.display = kindSel.value === "images" ? "" : "none";
      });
      var title = el("input", { type: "text", maxlength: "120", placeholder: "Title" });
      var desc = el("textarea", { maxlength: "500", rows: "2", placeholder: "Optional description" });
      var catSel = el("select", null, cats.map(function (c) { return el("option", { value: String(c.id), text: c.name }); }));
      var vis = el("select", null, [el("option", { value: "public", text: "Public — listed on Browse" }), el("option", { value: "unlisted", text: "Unlisted — only people with the link" })]);
      var go = el("button", { class: "btn", type: "submit", text: "Publish" });
      var msg = el("p", { class: "err" });
      var form = el("form", { class: "panel" }, [
        el("h2", { text: "Publish a magazine" }),
        el("label", { text: "What are you uploading?" }, [kindSel]),
        pdfLabel,
        imgBox,
        el("label", { text: "Title" }, [title]),
        el("label", { text: "Description" }, [desc]),
        el("label", { text: "Category" }, [catSel]),
        el("label", { text: "Who can find it" }, [vis]),
        el("p", { class: "lead", text: "Only upload things you have the right to share." }),
        el("div", { class: "row" }, [go, msg])
      ]);
      file.addEventListener("change", function () {
        if (file.files[0] && !title.value) title.value = file.files[0].name.replace(/\.pdf$/i, "").replace(/[_-]+/g, " ").trim();
      });
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        var cat = parseInt(catSel.value, 10) || null;
        if (kindSel.value === "images") uploadImages(picked, title.value.trim(), desc.value.trim(), cat, vis.value, go, msg);
        else upload(file.files[0], title.value.trim(), desc.value.trim(), cat, vis.value, go, msg);
      });
      v.appendChild(form);
    }
    v.appendChild(list);
    loadMine(list);
  }

  async function loadMine(list) {
    var r = await sb.from("magazines").select("*").eq("owner", user.id).order("created_at", { ascending: false });
    list.textContent = "";
    if (r.error) { list.appendChild(el("p", { class: "err", text: r.error.message })); return; }
    if (!r.data.length) { list.appendChild(el("p", { class: "lead", text: "You haven’t published anything yet." })); return; }
    r.data.forEach(function (m) {
      var acts = el("div", { class: "acts" }, [
        el("button", { class: "btn ghost", text: "Open", onclick: function () { location.hash = "#/m/" + m.id; } }),
        el("button", { class: "btn ghost", text: "Copy link", onclick: function () { copy(shareLink(m.id), "Link copied"); } }),
        el("button", { class: "btn ghost", text: "Embed code", onclick: function () { copy(embedCode(m.id), "Embed code copied"); } }),
        el("button", { class: "btn ghost", text: m.visibility === "public" ? "Make unlisted" : "Make public", onclick: async function () {
          var u = await sb.from("magazines").update({ visibility: m.visibility === "public" ? "unlisted" : "public" }).eq("id", m.id);
          if (u.error) toast(u.error.message); else loadMine(list);
        } }),
        confirmButton("Delete", async function () { if (await removeMagazine(m)) loadMine(list); })
      ]);
      var cn = catName(m.category_id);
      list.appendChild(el("div", { class: "mine" }, [
        el("img", { src: url(m.cover_path), alt: "" }),
        el("div", null, [el("h3", { text: m.title }), el("small", { text: m.pages + (m.kind === "images" ? " images · " : " pages · ") + (m.visibility === "public" ? "Public" : "Unlisted") + (cn ? " · " + cn : "") })]),
        acts
      ]));
    });
  }

  async function upload(file, title, desc, categoryId, visibility, btn, msg) {
    msg.textContent = "";
    if (!file) { msg.textContent = "Choose a PDF first."; return; }
    if (file.size > 50 * 1024 * 1024) { msg.textContent = "That file is over 50 MB."; return; }
    if (!title) { msg.textContent = "Add a title."; return; }
    btn.disabled = true;
    try {
      btn.textContent = "Reading…";
      var buf = await file.arrayBuffer();
      var pdf = await pdfjsLib.getDocument({ data: buf.slice(0) }).promise;
      var p1 = await pdf.getPage(1);
      var vp = p1.getViewport({ scale: 1 });
      var v2 = p1.getViewport({ scale: 480 / vp.width });
      var cv = document.createElement("canvas"); cv.width = Math.round(v2.width); cv.height = Math.round(v2.height);
      var ctx = cv.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
      await p1.render({ canvasContext: ctx, viewport: v2 }).promise;
      var cover = await new Promise(function (r) { cv.toBlob(r, "image/jpeg", 0.85); });
      var id = uuid();
      var pdfPath = user.id + "/" + id + ".pdf", coverPath = user.id + "/" + id + ".jpg";
      btn.textContent = "Uploading…";
      var a = await sb.storage.from(BUCKET).upload(pdfPath, file, { contentType: "application/pdf" });
      if (a.error) throw a.error;
      var c = await sb.storage.from(BUCKET).upload(coverPath, cover, { contentType: "image/jpeg" });
      if (c.error) { await sb.storage.from(BUCKET).remove([pdfPath]); throw c.error; }
      var ins = await sb.from("magazines").insert({
        id: id, owner: user.id, owner_name: (me && me.display_name) || (user.email || "").split("@")[0] || "Anonymous",
        title: title, description: desc, category_id: categoryId, pdf_path: pdfPath, cover_path: coverPath,
        pages: pdf.numPages, ratio: vp.width / vp.height, visibility: visibility
      });
      if (ins.error) { await sb.storage.from(BUCKET).remove([pdfPath, coverPath]); throw ins.error; }
      toast("Published!");
      renderMine();
    } catch (e) {
      msg.textContent = "Upload failed: " + ((e && e.message) || e);
      btn.disabled = false; btn.textContent = "Publish";
    }
  }

  function loadBitmap(file) {
    if (window.createImageBitmap) return createImageBitmap(file);
    return new Promise(function (res, rej) {
      var u = URL.createObjectURL(file), im = new Image();
      im.onload = function () { URL.revokeObjectURL(u); res(im); };
      im.onerror = function () { rej(new Error("Couldn’t read " + file.name)); };
      im.src = u;
    });
  }
  function drawPage(bmp, W, H) {
    var cv = document.createElement("canvas"); cv.width = W; cv.height = H;
    var ctx = cv.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);
    var sc = Math.min(W / bmp.width, H / bmp.height), w = bmp.width * sc, h = bmp.height * sc;
    ctx.drawImage(bmp, (W - w) / 2, (H - h) / 2, w, h);
    return cv;
  }
  function toJpeg(cv, q) { return new Promise(function (r) { cv.toBlob(r, "image/jpeg", q); }); }

  async function uploadImages(files, title, desc, categoryId, visibility, btn, msg) {
    msg.textContent = "";
    if (!files.length) { msg.textContent = "Choose some images first."; return; }
    if (files.length > MAX_PAGES) { msg.textContent = "Up to " + MAX_PAGES + " images per magazine."; return; }
    if (!title) { msg.textContent = "Add a title."; return; }
    btn.disabled = true;
    var id = uuid(), folder = user.id + "/" + id, uploaded = [];
    try {
      var first = await loadBitmap(files[0]);
      var ratio = first.width / first.height;
      var W = ratio >= 1 ? 1600 : Math.round(1600 * ratio), H = ratio >= 1 ? Math.round(1600 / ratio) : 1600;
      var paths = [], coverPath = folder + "/cover.jpg";
      for (var i = 0; i < files.length; i++) {
        btn.textContent = "Page " + (i + 1) + " of " + files.length + "…";
        var bmp = i === 0 ? first : await loadBitmap(files[i]);
        var cv = drawPage(bmp, W, H);
        if (bmp.close) bmp.close();
        var blob = await toJpeg(cv, 0.85);
        var p = folder + "/p" + String(i + 1).padStart(3, "0") + ".jpg";
        var up = await sb.storage.from(BUCKET).upload(p, blob, { contentType: "image/jpeg" });
        if (up.error) throw up.error;
        uploaded.push(p); paths.push(p);
        if (i === 0) {
          var sm = document.createElement("canvas"); sm.width = 480; sm.height = Math.round(480 / ratio);
          sm.getContext("2d").drawImage(cv, 0, 0, sm.width, sm.height);
          var cu = await sb.storage.from(BUCKET).upload(coverPath, await toJpeg(sm, 0.85), { contentType: "image/jpeg" });
          if (cu.error) throw cu.error;
          uploaded.push(coverPath);
        }
      }
      var ins = await sb.from("magazines").insert({
        id: id, owner: user.id, owner_name: (me && me.display_name) || (user.email || "").split("@")[0] || "Anonymous",
        title: title, description: desc, category_id: categoryId, kind: "images", pdf_path: null, image_paths: paths,
        cover_path: coverPath, pages: paths.length, ratio: ratio, visibility: visibility
      });
      if (ins.error) throw ins.error;
      toast("Published!");
      renderMine();
    } catch (e) {
      if (uploaded.length) await sb.storage.from(BUCKET).remove(uploaded);
      msg.textContent = "Upload failed: " + ((e && e.message) || e);
      btn.disabled = false; btn.textContent = "Publish";
    }
  }

  // ---------- admin ----------
  async function renderAdmin() {
    var v = view;
    v.textContent = "";
    if (!isAdmin()) {
      v.appendChild(el("h1", { text: "Admin" }));
      v.appendChild(el("div", { class: "empty" }, [el("b", { text: "Admins only" }), document.createTextNode(user ? "Your account isn’t an admin." : "Sign in with an admin account.")]));
      return;
    }
    if (!cats.length) await loadCats();
    var root = el("div", { class: "admin" });
    v.appendChild(el("h1", { text: "Admin" }));
    v.appendChild(root);
    var secReports = el("div"), secPeople = el("div"), secInvites = el("div"), secMags = el("div"), secCats = el("div");
    [secReports, secPeople, secInvites, secMags, secCats].forEach(function (s) { root.appendChild(s); });
    loadReports(secReports); loadPeople(secPeople); loadInvites(secInvites, secPeople); loadAllMags(secMags); loadCatAdmin(secCats);
  }
  function head(box, title, sub) {
    box.textContent = "";
    box.appendChild(el("h2", { text: title }));
    if (sub) box.appendChild(el("p", { class: "sub", text: sub }));
  }

  async function loadReports(box) {
    head(box, "Reports", "Open reports from readers.");
    refreshBadge();
    var r = await sb.from("reports").select("*, magazines(id,title,owner_name,pdf_path,cover_path)").eq("status", "open").order("created_at", { ascending: false });
    if (r.error) { box.appendChild(el("p", { class: "err", text: r.error.message })); return; }
    if (!r.data.length) { box.appendChild(el("p", { class: "sub", text: "No open reports." })); return; }
    r.data.forEach(function (rep) {
      var m = rep.magazines;
      var acts = el("div", { class: "acts" }, [
        m ? el("button", { class: "btn ghost", text: "Open", onclick: function () { location.hash = "#/m/" + m.id; } }) : null,
        el("button", { class: "btn ghost", text: "Dismiss", onclick: async function () {
          var u = await sb.from("reports").update({ status: "dismissed" }).eq("id", rep.id);
          if (u.error) toast(u.error.message); else loadReports(box);
        } }),
        m ? confirmButton("Remove magazine", async function () { if (await removeMagazine(m)) { toast("Removed"); renderAdmin(); } }, "ghost") : null
      ]);
      box.appendChild(el("div", { class: "arow" }, [
        el("div", null, [
          el("b", { text: m ? m.title : "(magazine already removed)" }),
          el("small", { text: "Reason: " + rep.reason + (m ? " · by " + m.owner_name : "") + " · " + new Date(rep.created_at).toLocaleDateString() }),
          rep.details ? el("small", { text: "“" + rep.details + "”" }) : null
        ]),
        acts
      ]));
    });
  }

  async function loadPeople(box) {
    head(box, "People", "New sign-ups wait here until you approve them. Pending and suspended people can read but not upload.");
    refreshBadge();
    var r = await sb.from("profiles").select("*").order("created_at", { ascending: false });
    if (r.error) { box.appendChild(el("p", { class: "err", text: r.error.message })); return; }
    var order = { pending: 0, approved: 1, suspended: 2 };
    r.data.sort(function (a, b) { return order[a.status] - order[b.status]; });
    r.data.forEach(function (p) {
      function setStatus(s) { return async function () {
        var u = await sb.from("profiles").update({ status: s }).eq("id", p.id);
        if (u.error) toast(u.error.message); else loadPeople(box);
      }; }
      var acts = el("div", { class: "acts" });
      if (p.id !== user.id) {
        if (p.status !== "approved") acts.appendChild(el("button", { class: "btn", text: "Approve", onclick: setStatus("approved") }));
        if (p.status !== "suspended") acts.appendChild(el("button", { class: "btn ghost", text: p.status === "pending" ? "Reject" : "Suspend", onclick: setStatus("suspended") }));
      } else acts.appendChild(el("small", { text: "You" }));
      box.appendChild(el("div", { class: "arow" }, [
        el("div", null, [
          el("b", { text: p.display_name }),
          el("span", { class: "tag " + p.status, text: p.status + (p.role === "admin" ? " · admin" : "") }),
          el("small", { text: p.email })
        ]),
        acts
      ]));
    });
  }

  async function loadInvites(box, peopleBox) {
    head(box, "Add users", "Paste one or more emails. When someone signs up with one, they’re approved automatically. (To create a ready-made account instead, use Authentication → Add user in the Supabase dashboard.)");
    var input = el("textarea", { rows: "3", placeholder: "Paste one or many emails, separated by commas, spaces or new lines", "aria-label": "Emails to pre-approve" });
    input.style.cssText = "flex:1;padding:9px 12px;border:1px solid var(--line);border-radius:10px;background:var(--card);font:15px system-ui,sans-serif";
    var addBtn = el("button", { class: "btn", type: "submit", text: "Pre-approve" });
    var form = el("form", { class: "inline" }, [input, addBtn]);
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      var seen = {}, emails = [], bad = 0;
      input.value.split(/[\s,;]+/).forEach(function (t) {
        t = t.trim().toLowerCase(); if (!t) return;
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t)) { bad++; return; }
        if (!seen[t]) { seen[t] = 1; emails.push(t); }
      });
      if (!emails.length) { toast(bad ? "Those don’t look like email addresses." : "Paste at least one email."); return; }
      addBtn.disabled = true;
      var ex = await sb.from("profiles").select("id,email,status").in("email", emails);
      if (ex.error) { toast(ex.error.message); addBtn.disabled = false; return; }
      var have = {}, toApprove = [], suspended = 0, alreadyOk = 0;
      ex.data.forEach(function (p) {
        have[p.email.toLowerCase()] = 1;
        if (p.status === "pending") toApprove.push(p.id);
        else if (p.status === "suspended") suspended++;
        else alreadyOk++;
      });
      var fresh = emails.filter(function (m) { return !have[m]; });
      var approvedNow = 0, invitedNow = 0, err = null;
      if (toApprove.length) {
        var u = await sb.from("profiles").update({ status: "approved" }).in("id", toApprove);
        if (u.error) err = u.error; else approvedNow = toApprove.length;
      }
      if (fresh.length && !err) {
        var i = await sb.from("invites").upsert(fresh.map(function (m) { return { email: m }; }));
        if (i.error) err = i.error; else invitedNow = fresh.length;
      }
      addBtn.disabled = false;
      if (err) { toast(err.message); return; }
      var parts = [];
      if (invitedNow) parts.push(invitedNow + " pre-approved");
      if (approvedNow) parts.push(approvedNow + " existing account" + (approvedNow === 1 ? "" : "s") + " approved");
      if (alreadyOk) parts.push(alreadyOk + " already approved");
      if (suspended) parts.push(suspended + " suspended (left alone)");
      if (bad) parts.push(bad + " not an email");
      toast(parts.join(", ") + ".");
      input.value = ""; loadInvites(box, peopleBox); loadPeople(peopleBox);
    });
    box.appendChild(form);
    var r = await sb.from("invites").select("*").order("created_at", { ascending: false });
    (r.data || []).forEach(function (inv) {
      box.appendChild(el("div", { class: "arow" }, [
        el("div", null, [el("b", { text: inv.email }), el("small", { text: "Waiting for them to sign up" })]),
        el("div", { class: "acts" }, [el("button", { class: "btn ghost", text: "Remove", onclick: async function () {
          await sb.from("invites").delete().eq("email", inv.email); loadInvites(box, peopleBox);
        } })])
      ]));
    });
  }

  async function loadAllMags(box) {
    head(box, "All magazines", "Remove anything that shouldn’t be here. This deletes the PDF and cover too.");
    var r = await sb.from("magazines").select("*").order("created_at", { ascending: false }).limit(200);
    if (r.error) { box.appendChild(el("p", { class: "err", text: r.error.message })); return; }
    if (!r.data.length) { box.appendChild(el("p", { class: "sub", text: "Nothing uploaded yet." })); return; }
    r.data.forEach(function (m) {
      box.appendChild(el("div", { class: "arow" }, [
        el("div", null, [el("b", { text: m.title }), el("small", { text: m.owner_name + " · " + m.pages + " pages · " + m.visibility })]),
        el("div", { class: "acts" }, [
          el("button", { class: "btn ghost", text: "Open", onclick: function () { location.hash = "#/m/" + m.id; } }),
          confirmButton("Remove", async function () { if (await removeMagazine(m)) { toast("Removed"); loadAllMags(box); } })
        ])
      ]));
    });
  }

  async function loadCatAdmin(box) {
    head(box, "Categories", "Shown as filters on Browse and in the upload form.");
    await loadCats();
    var input = el("input", { type: "text", maxlength: "40", placeholder: "New category" });
    var form = el("form", { class: "inline" }, [input, el("button", { class: "btn", type: "submit", text: "Add" })]);
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      var name = input.value.trim(); if (!name) return;
      var r = await sb.from("categories").insert({ name: name });
      if (r.error) toast(r.error.message); else { input.value = ""; loadCatAdmin(box); }
    });
    box.appendChild(form);
    cats.forEach(function (c) {
      box.appendChild(el("div", { class: "arow" }, [
        el("div", null, [el("b", { text: c.name })]),
        el("div", { class: "acts" }, [confirmButton("Delete", async function () {
          var d = await sb.from("categories").delete().eq("id", c.id);
          if (d.error) toast(d.error.message); else loadCatAdmin(box);
        })])
      ]));
    });
  }

  // ---------- reporting ----------
  var repDlg = $("reportDlg");
  $("rReport").addEventListener("click", function () {
    if (!current) return;
    if (!user) { openAuth("in"); toast("Sign in to report a magazine"); return; }
    $("repErr").textContent = ""; $("repDetails").value = ""; repDlg.showModal();
  });
  $("repCancel").addEventListener("click", function () { repDlg.close(); });
  $("reportForm").addEventListener("submit", async function (e) {
    e.preventDefault();
    if (!current) return;
    $("repSubmit").disabled = true;
    var r = await sb.from("reports").insert({ magazine_id: current.id, reason: $("repReason").value, details: $("repDetails").value.trim() });
    $("repSubmit").disabled = false;
    if (r.error) { $("repErr").textContent = r.error.message; return; }
    repDlg.close(); toast("Thanks — an admin will take a look.");
  });

  // ---------- reader ----------
  var reader = $("reader"), loadEl = $("load"), loadBar = $("loadBar"), loadTxt = $("loadTxt"),
    countEl = $("count"), bookEl = $("book"), flip = null, token = 0, current = null;

  async function openMagazineById(id, embed) {
    if (current && current.id === id && reader.classList.contains("open")) return;
    // Fetched by id through a database function, so unlisted magazines open by link
    // without the table itself being readable by everyone.
    var rr = await sb.rpc("get_magazine", { mag_id: id });
    var r = { error: rr.error, data: rr.data && rr.data[0] };
    if (r.error || !r.data) {
      if (embed) { view.textContent = "This magazine isn’t available."; return; }
      toast("Magazine not found"); location.hash = "#/"; return;
    }
    if (!embed && !view.childNodes.length) renderBrowse();
    openReader(r.data);
  }

  async function openReader(m) {
    var my = ++token; current = m;
    reader.classList.add("open"); document.body.style.overflow = "hidden";
    $("rTitle").textContent = m.title + " — " + m.owner_name;
    countEl.textContent = ""; loadEl.classList.add("on"); loadBar.style.width = "0"; loadTxt.textContent = "Preparing pages…";
    destroyBook();
    try {
      var ratio = m.ratio || 0.75;
      var st = $("stage").getBoundingClientRect();
      var narrow = st.width < 700;
      var pageH = Math.min(st.height - 20, (narrow ? st.width - 20 : (st.width - 140) / 2) / ratio);
      var pageW = pageH * ratio;
      var imgs = [];
      if (m.kind === "images") {
        var paths = (m.image_paths || []).slice(0, MAX_PAGES), done = 0;
        imgs = paths.map(function (p) { return url(p); });
        await new Promise(function (resolve) {
          if (!imgs.length) return resolve();
          imgs.forEach(function (u) {
            var im = new Image();
            im.onload = im.onerror = function () {
              done++; loadBar.style.width = Math.round(done / imgs.length * 100) + "%";
              loadTxt.textContent = "Loading page " + done + " of " + imgs.length + "…";
              if (done === imgs.length) resolve();
            };
            im.src = u;
          });
        });
      } else {
        var pdf = await pdfjsLib.getDocument({ url: url(m.pdf_path) }).promise;
        var n = Math.min(pdf.numPages, MAX_PAGES);
        var targetW = Math.min(1100, Math.round(pageW * Math.min(window.devicePixelRatio || 1, 2)));
        for (var i = 1; i <= n; i++) {
          if (my !== token) return;
          var pg = await pdf.getPage(i);
          var v0 = pg.getViewport({ scale: 1 });
          var vp = pg.getViewport({ scale: targetW / v0.width });
          var cv = document.createElement("canvas"); cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
          var ctx = cv.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
          await pg.render({ canvasContext: ctx, viewport: vp }).promise;
          imgs.push(cv.toDataURL("image/jpeg", 0.85));
          loadBar.style.width = Math.round(i / n * 100) + "%";
          loadTxt.textContent = "Preparing page " + i + " of " + n + "…";
          pg.cleanup();
        }
      }
      if (my !== token) return;
      bookEl.style.width = (narrow ? pageW : pageW * 2) + "px"; bookEl.style.height = pageH + "px";
      flip = new St.PageFlip(bookEl, {
        width: Math.round(pageW), height: Math.round(pageH), size: "fixed", showCover: true,
        usePortrait: narrow, maxShadowOpacity: 0.5, mobileScrollSupport: false, flippingTime: 700
      });
      flip.loadFromImages(imgs);
      flip.on("flip", updateCount);
      updateCount();
      loadEl.classList.remove("on");
    } catch (e) { loadTxt.textContent = "Couldn’t open this magazine: " + ((e && e.message) || e); loadBar.style.width = "0"; }
  }
  function updateCount() { if (flip) countEl.textContent = "Page " + (flip.getCurrentPageIndex() + 1) + " of " + flip.getPageCount(); }
  // The flipbook library removes its container element from the page when destroyed,
  // so always make sure a fresh, attached #book exists before the next one is built.
  function destroyBook() {
    try { if (flip) flip.destroy(); } catch (e) {}
    flip = null;
    if (!bookEl.isConnected) {
      var fresh = document.createElement("div");
      fresh.id = "book";
      $("stage").insertBefore(fresh, $("next"));
      bookEl = fresh;
    } else {
      bookEl.textContent = ""; bookEl.removeAttribute("style"); bookEl.className = "";
    }
  }
  function closeReader(silent) {
    token++; current = null; reader.classList.remove("open"); document.body.style.overflow = ""; destroyBook();
    if (!silent && /^#\/m\//.test(location.hash)) location.hash = "#/";
  }
  $("rClose").addEventListener("click", function () { closeReader(false); });
  $("rShare").addEventListener("click", function () { if (current) copy(shareLink(current.id), "Link copied"); });
  $("rEmbed").addEventListener("click", function () { if (current) copy(embedCode(current.id), "Embed code copied — paste it into your site’s HTML"); });
  $("prev").addEventListener("click", function () { if (flip) flip.flipPrev(); });
  $("next").addEventListener("click", function () { if (flip) flip.flipNext(); });
  document.addEventListener("keydown", function (e) {
    if (!reader.classList.contains("open")) return;
    if (e.key === "Escape" && !document.body.classList.contains("embed") && !repDlg.open) closeReader(false);
    else if (e.key === "ArrowRight" && flip) flip.flipNext();
    else if (e.key === "ArrowLeft" && flip) flip.flipPrev();
  });

  // ---------- boot ----------
  sb.auth.getSession().then(async function (r) {
    user = r.data.session ? r.data.session.user : null;
    await Promise.all([loadProfile(), loadCats()]);
    paintNav();
    route();
  });
})();
