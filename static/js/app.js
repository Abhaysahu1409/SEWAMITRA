/* SEWAMITRA Vanilla JavaScript Controller */
(function () {
  function getCsrfToken() {
    const meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? meta.getAttribute('content') : '';
  }

  function showToast(message, type = 'info') {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      document.body.appendChild(container);
    }
    const toast = document.createElement('div');
    toast.className = `alert alert-${type === 'error' ? 'error' : type === 'success' ? 'success' : 'info'}`;
    toast.style.boxShadow = '0 8px 24px rgba(15,23,42,0.12)';
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 4200);
  }

  async function postJson(url, payload) {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': getCsrfToken(),
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ ...payload, csrf_token: getCsrfToken() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Request failed');
    }
    return data;
  }

  // Global Back Button across all pages
  document.querySelectorAll('[data-back-btn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ref = document.referrer || '';
      const sameOrigin = ref.startsWith(window.location.origin) && ref !== window.location.href;
      if (sameOrigin && window.history.length > 1) {
        window.history.back();
        return;
      }
      const path = window.location.pathname;
      if (path.startsWith('/worker/')) {
        window.location.href = '/workers';
      } else if (path.startsWith('/register/')) {
        window.location.href = '/login';
      } else if (['/bookings', '/wallet', '/messages', '/notifications', '/reviews', '/safety', '/admin'].includes(path) || path.startsWith('/dashboard/')) {
        window.location.href = path === '/dashboard' ? '/' : '/dashboard';
      } else if (path !== '/') {
        window.location.href = '/';
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  });

  // Mobile Menu Drawer Toggle
  const menuBtn = document.getElementById('mobile-menu-toggle');
  const mobileDrawer = document.getElementById('mobile-drawer');
  if (menuBtn && mobileDrawer) {
    menuBtn.addEventListener('click', () => {
      const open = mobileDrawer.classList.toggle('open');
      menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  // Demo Credential 1-Click Sign-In Buttons on Login / Register Page
  document.querySelectorAll('[data-demo-email]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const email = btn.getAttribute('data-demo-email') || '';
      const pass = btn.getAttribute('data-demo-pass') || 'Demo@1234';
      const emailInput = document.getElementById('login-email');
      const passInput = document.getElementById('login-password');
      btn.disabled = true;
      showToast(`Signing in as ${email}...`, 'info');
      if (emailInput && passInput && emailInput.form) {
        emailInput.value = email;
        passInput.value = pass;
        emailInput.form.submit();
      } else {
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = '/login';
        const fields = { email, password: pass, csrf_token: getCsrfToken() };
        Object.entries(fields).forEach(([k, v]) => {
          const inp = document.createElement('input');
          inp.type = 'hidden';
          inp.name = k;
          inp.value = v;
          form.appendChild(inp);
        });
        document.body.appendChild(form);
        form.submit();
      }
    });
  });

  // Generic AJAX Form Handler ([data-ajax-form])
  document.querySelectorAll('form[data-ajax-form]').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const submitBtn = form.querySelector('button[type="submit"]');
      const originalText = submitBtn ? submitBtn.textContent : '';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Processing...';
      }
      try {
        const action = form.getAttribute('action');
        if (form.getAttribute('enctype') === 'multipart/form-data') {
          const fd = new FormData(form);
          fd.set('csrf_token', getCsrfToken());
          const res = await fetch(action, {
            method: 'POST',
            headers: { 'X-CSRF-Token': getCsrfToken() },
            body: fd,
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || 'Upload failed');
        } else {
          const fd = new FormData(form);
          const payload = {};
          fd.forEach((val, key) => {
            payload[key] = val;
          });
          await postJson(action, payload);
        }
        const successMsg = form.getAttribute('data-success-msg') || 'Saved successfully.';
        showToast(successMsg, 'success');
        const redirectTarget = form.getAttribute('data-redirect');
        setTimeout(() => {
          if (redirectTarget) window.location.href = redirectTarget;
          else window.location.reload();
        }, 650);
      } catch (err) {
        showToast(err.message || 'Action failed', 'error');
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = originalText;
        }
      }
    });
  });

  // Generic Action Button ([data-action-url])
  document.querySelectorAll('[data-action-url]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const url = btn.getAttribute('data-action-url');
      const payloadRaw = btn.getAttribute('data-action-payload') || '{}';
      const successMsg = btn.getAttribute('data-success-msg') || 'Updated successfully.';
      btn.disabled = true;
      try {
        await postJson(url, JSON.parse(payloadRaw));
        showToast(successMsg, 'success');
        setTimeout(() => window.location.reload(), 550);
      } catch (err) {
        showToast(err.message || 'Action failed', 'error');
        btn.disabled = false;
      }
    });
  });

  // Worker Availability Switcher
  document.querySelectorAll('[data-availability-btn]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const status = btn.getAttribute('data-availability-btn');
      try {
        await postJson('/api/worker/availability', { availability_status: status });
        showToast(`Availability updated to ${status}`, 'success');
        setTimeout(() => window.location.reload(), 450);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  // Razorpay Test Mode Modal Flow
  const rzpModal = document.getElementById('razorpay-test-modal');
  const openRzpBtns = document.querySelectorAll('[data-open-razorpay]');
  const closeRzpBtn = document.getElementById('close-razorpay-modal');
  const confirmRzpBtn = document.getElementById('confirm-razorpay-test');

  if (rzpModal && openRzpBtns.length > 0) {
    openRzpBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-rzp-mode') || 'booking';
        const bookingId = btn.getAttribute('data-booking-id') || '';
        const amount = btn.getAttribute('data-amount') || '500';
        document.getElementById('rzp-modal-amount').textContent = `₹${amount}`;
        rzpModal.setAttribute('data-mode', mode);
        rzpModal.setAttribute('data-booking-id', bookingId);
        rzpModal.setAttribute('data-amount', amount);
        rzpModal.classList.add('open');
      });
    });

    if (closeRzpBtn) {
      closeRzpBtn.addEventListener('click', () => rzpModal.classList.remove('open'));
    }

    if (confirmRzpBtn) {
      confirmRzpBtn.addEventListener('click', async () => {
        const mode = rzpModal.getAttribute('data-mode');
        const bookingId = rzpModal.getAttribute('data-booking-id');
        const amount = rzpModal.getAttribute('data-amount');
        confirmRzpBtn.disabled = true;
        confirmRzpBtn.textContent = 'Processing Test Payment...';
        try {
          if (mode === 'topup') {
            await postJson('/api/wallet/add-test-funds', { amount: Number(amount) });
            showToast(`Razorpay Test Mode: ₹${amount} added to wallet.`, 'success');
          } else {
            await postJson(`/api/bookings/${bookingId}/pay`, { method: 'razorpay_test' });
            showToast('Razorpay Test Mode payment recorded!', 'success');
          }
          setTimeout(() => window.location.reload(), 650);
        } catch (err) {
          showToast(err.message, 'error');
          confirmRzpBtn.disabled = false;
          confirmRzpBtn.textContent = 'Complete Simulated Test Payment';
        }
      });
    }
  }

  // Wallet Topup Dynamic Amount Binding
  const topupInput = document.getElementById('topup-amount-input');
  const topupBtn = document.getElementById('topup-rzp-btn');
  if (topupInput && topupBtn) {
    topupInput.addEventListener('input', () => {
      topupBtn.setAttribute('data-amount', topupInput.value || '500');
    });
  }

  // Business Inquiry Modal
  const bizModal = document.getElementById('business-inquiry-modal');
  const closeBizModal = document.getElementById('close-biz-modal');
  document.querySelectorAll('[data-open-inquiry]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!bizModal) return;
      document.getElementById('inq-business-id').value = btn.getAttribute('data-business-id') || '';
      document.getElementById('inq-business-name').textContent = btn.getAttribute('data-business-name') || '';
      bizModal.classList.add('open');
    });
  });
  if (closeBizModal && bizModal) {
    closeBizModal.addEventListener('click', () => bizModal.classList.remove('open'));
  }

  // Price Difference Label Helper
  function formatOfferDiff(offered, base) {
    if (!base || base <= 0 || !offered || offered <= 0) return { text: '', cls: '' };
    const diff = Math.round(offered - base);
    const pct = Math.round((Math.abs(diff) / base) * 100);
    if (diff === 0) return { text: 'Matches listed rate', cls: '' };
    if (diff < 0) return { text: `₹${Math.abs(diff)} below listed rate (-${pct}%)`, cls: 'is-savings' };
    return { text: `₹${diff} above listed rate (+${pct}%)`, cls: 'is-higher' };
  }

  function applyOfferDiff(el, offered, base) {
    if (!el) return;
    const info = formatOfferDiff(offered, base);
    el.textContent = info.text;
    el.className = `nego-diff-line${info.cls ? ' ' + info.cls : ''}`;
  }

  // Global Quick Price Negotiation Modal
  const negoModal = document.getElementById('negotiate-price-modal');
  const closeNegoBtn = document.getElementById('close-negotiate-modal');
  if (negoModal) {
    const baseInput = document.getElementById('nego-base-price');
    const budgetInput = document.getElementById('nego-budget');
    const diffEl = document.getElementById('nego-diff-label');
    const titleInput = document.getElementById('nego-service-title');
    const workerIdInput = document.getElementById('nego-worker-id');
    const serviceIdInput = document.getElementById('nego-service-id');
    const descInput = document.getElementById('nego-desc');
    const displayWorker = document.getElementById('nego-display-worker');
    const displayService = document.getElementById('nego-display-service');
    const displayBase = document.getElementById('nego-display-base');
    const signinLink = document.getElementById('nego-signin-link');
    const profileLink = document.getElementById('nego-profile-link');
    const presetBtns = negoModal.querySelectorAll('[data-nego-pct]');

    function syncPresetHighlight(offered, base) {
      presetBtns.forEach((pBtn) => {
        const pct = Number(pBtn.getAttribute('data-nego-pct') || '0');
        const expected = Math.max(50, Math.round((base * (100 + pct)) / 100));
        pBtn.classList.toggle('active', Math.abs(offered - expected) <= 1);
      });
    }

    document.querySelectorAll('[data-open-negotiate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const workerId = btn.getAttribute('data-worker-id') || '';
        const workerName = btn.getAttribute('data-worker-name') || 'Local Worker';
        const serviceId = btn.getAttribute('data-service-id') || '';
        const serviceTitle = btn.getAttribute('data-service-title') || 'Home Service';
        const basePrice = Math.max(100, Number(btn.getAttribute('data-base-price') || '500'));
        const defaultOffer = Math.max(50, Math.round(basePrice * 0.9));

        if (baseInput) baseInput.value = String(basePrice);
        if (budgetInput) budgetInput.value = String(defaultOffer);
        if (titleInput) titleInput.value = serviceTitle;
        if (workerIdInput) workerIdInput.value = workerId;
        if (serviceIdInput) serviceIdInput.value = serviceId;
        if (descInput && !descInput.value) {
          descInput.placeholder = `Describe work for ${serviceTitle} and any parts or timing needs.`;
        }
        if (displayWorker) displayWorker.textContent = workerName;
        if (displayService) displayService.textContent = serviceTitle;
        if (displayBase) displayBase.textContent = `₹${Math.round(basePrice)}`;
        if (signinLink && workerId) {
          signinLink.href = `/login?next=/worker/${encodeURIComponent(workerId)}`;
        }
        if (profileLink && workerId) {
          profileLink.href = `/worker/${encodeURIComponent(workerId)}`;
        }

        applyOfferDiff(diffEl, defaultOffer, basePrice);
        syncPresetHighlight(defaultOffer, basePrice);
        negoModal.classList.add('open');
      });
    });

    presetBtns.forEach((pBtn) => {
      pBtn.addEventListener('click', () => {
        const basePrice = Number(baseInput ? baseInput.value : 500) || 500;
        const pct = Number(pBtn.getAttribute('data-nego-pct') || '0');
        const nextOffer = Math.max(50, Math.round((basePrice * (100 + pct)) / 100));
        if (budgetInput) budgetInput.value = String(nextOffer);
        applyOfferDiff(diffEl, nextOffer, basePrice);
        syncPresetHighlight(nextOffer, basePrice);
      });
    });

    if (budgetInput) {
      budgetInput.addEventListener('input', () => {
        const basePrice = Number(baseInput ? baseInput.value : 500) || 500;
        const val = Number(budgetInput.value || 0);
        applyOfferDiff(diffEl, val, basePrice);
        syncPresetHighlight(val, basePrice);
      });
    }

    if (closeNegoBtn) {
      closeNegoBtn.addEventListener('click', () => negoModal.classList.remove('open'));
    }
    negoModal.addEventListener('click', (e) => {
      if (e.target === negoModal) negoModal.classList.remove('open');
    });
  }

  // Worker Profile: Service Dropdown Sync + Quick Offer Presets
  const wpSelect = document.getElementById('bk-srv');
  const wpTitle = document.getElementById('bk-title');
  const wpBudget = document.getElementById('bk-budget');
  const wpDiff = document.getElementById('wp-nego-diff');
  const wpListed = document.getElementById('wp-listed-rate');
  const wpPresetBtns = document.querySelectorAll('[data-wp-pct]');

  if (wpSelect && wpBudget) {
    function getWpBase() {
      const opt = wpSelect.options[wpSelect.selectedIndex];
      return Number(opt ? opt.getAttribute('data-base-price') : 0) || Number(wpBudget.getAttribute('data-default-base') || 400);
    }

    function refreshWpDiff() {
      const base = getWpBase();
      const val = Number(wpBudget.value || 0);
      if (wpListed) wpListed.textContent = `₹${Math.round(base)}`;
      applyOfferDiff(wpDiff, val, base);
      wpPresetBtns.forEach((b) => {
        const pct = Number(b.getAttribute('data-wp-pct') || '0');
        const expected = Math.max(50, Math.round((base * (100 + pct)) / 100));
        b.classList.toggle('active', Math.abs(val - expected) <= 1);
      });
    }

    wpSelect.addEventListener('change', () => {
      const opt = wpSelect.options[wpSelect.selectedIndex];
      const title = opt ? opt.getAttribute('data-title') : '';
      const base = getWpBase();
      if (wpTitle && title) wpTitle.value = title;
      wpBudget.value = String(Math.round(base));
      refreshWpDiff();
    });

    wpPresetBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const base = getWpBase();
        const pct = Number(btn.getAttribute('data-wp-pct') || '0');
        wpBudget.value = String(Math.max(50, Math.round((base * (100 + pct)) / 100)));
        refreshWpDiff();
      });
    });

    wpBudget.addEventListener('input', refreshWpDiff);
    document.querySelectorAll('[data-pick-service]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const srvId = btn.getAttribute('data-pick-service') || '';
        wpSelect.value = srvId;
        wpSelect.dispatchEvent(new Event('change'));
        const base = getWpBase();
        wpBudget.value = String(Math.max(50, Math.round(base * 0.9)));
        refreshWpDiff();
        wpBudget.focus();
        wpBudget.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });

    refreshWpDiff();
  }

  // Bookings Page: Counter-Offer Quick Presets
  const qAmtInput = document.getElementById('q-amt');
  const qDiffEl = document.getElementById('q-nego-diff');
  const qPresetBtns = document.querySelectorAll('[data-counter-pct]');
  if (qAmtInput && qPresetBtns.length > 0) {
    const qBase = Number(qAmtInput.getAttribute('data-base-offer') || qAmtInput.value || 0);
    function refreshQDiff() {
      const val = Number(qAmtInput.value || 0);
      applyOfferDiff(qDiffEl, val, qBase);
      qPresetBtns.forEach((b) => {
        const pct = Number(b.getAttribute('data-counter-pct') || '0');
        const expected = Math.max(50, Math.round((qBase * (100 + pct)) / 100));
        b.classList.toggle('active', Math.abs(val - expected) <= 1);
      });
    }
    qPresetBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const pct = Number(btn.getAttribute('data-counter-pct') || '0');
        qAmtInput.value = String(Math.max(50, Math.round((qBase * (100 + pct)) / 100)));
        refreshQDiff();
      });
    });
    qAmtInput.addEventListener('input', refreshQDiff);
    refreshQDiff();
  }

  // Light / Dark Theme Toggle
  document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const isDark = document.documentElement.classList.toggle('dark');
      try {
        localStorage.setItem('sewamitra_theme', isDark ? 'dark' : 'light');
      } catch (e) {}
    });
  });

  // SEWAMITRA Sahayak AI Assistant Controller
  const aiFab = document.getElementById('ai-fab');
  const aiPanel = document.getElementById('ai-assistant-panel');
  const aiCloseBtn = document.getElementById('ai-close-btn');
  const aiClearBtn = document.getElementById('ai-clear-btn');
  const aiMessagesEl = document.getElementById('ai-chat-messages');
  const aiQuickEl = document.getElementById('ai-quick-prompts');
  const aiForm = document.getElementById('ai-chat-form');
  const aiInput = document.getElementById('ai-chat-input');
  const aiSendBtn = document.getElementById('ai-chat-send');

  if (aiFab && aiPanel && aiMessagesEl && aiForm && aiInput) {
    const STORAGE_KEY = 'sewamitra_ai_history_v1';
    const OPEN_KEY = 'sewamitra_ai_open_v1';
    const WELCOME_TEXT =
      'Namaste! I am SEWAMITRA Sahayak. Ask me to estimate repair costs, find verified local workers, draft quotation replies, or explain community bookings.';

    function loadHistory() {
      try {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }

    function saveHistory(items) {
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(-16)));
      } catch {}
    }

    let history = loadHistory();

    function appendSafeFormattedText(container, text) {
      const tokenRegex = /(\*\*[^*]+\*\*|\/(?:worker\/\d+|workers|services|community|businesses|bookings|wallet|safety|notifications|messages|reviews|about))/g;
      let lastIndex = 0;
      let match;
      while ((match = tokenRegex.exec(text)) !== null) {
        if (match.index > lastIndex) {
          container.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
        }
        const token = match[0];
        if (token.startsWith('**') && token.endsWith('**')) {
          const strong = document.createElement('strong');
          strong.textContent = token.slice(2, -2);
          container.appendChild(strong);
        } else {
          const a = document.createElement('a');
          a.href = token;
          a.textContent = token;
          container.appendChild(a);
        }
        lastIndex = tokenRegex.lastIndex;
      }
      if (lastIndex < text.length) {
        container.appendChild(document.createTextNode(text.slice(lastIndex)));
      }
    }

    function renderMessages() {
      aiMessagesEl.textContent = '';
      const intro = document.createElement('div');
      intro.className = 'ai-msg theirs';
      intro.textContent = WELCOME_TEXT;
      aiMessagesEl.appendChild(intro);

      history.forEach((m) => {
        const bubble = document.createElement('div');
        bubble.className = `ai-msg ${m.role === 'user' ? 'mine' : m.isError ? 'error' : 'theirs'}`;
        appendSafeFormattedText(bubble, m.text);
        aiMessagesEl.appendChild(bubble);
      });

      if (aiQuickEl) {
        aiQuickEl.style.display = history.length === 0 ? 'flex' : 'none';
      }
      aiMessagesEl.scrollTop = aiMessagesEl.scrollHeight;
    }

    function setOpen(open) {
      aiPanel.classList.toggle('open', open);
      aiPanel.setAttribute('aria-hidden', open ? 'false' : 'true');
      aiFab.setAttribute('aria-expanded', open ? 'true' : 'false');
      try {
        sessionStorage.setItem(OPEN_KEY, open ? '1' : '0');
      } catch {}
      if (open) {
        renderMessages();
        setTimeout(() => aiInput.focus(), 50);
      }
    }

    aiFab.addEventListener('click', () => {
      setOpen(!aiPanel.classList.contains('open'));
    });

    if (aiCloseBtn) {
      aiCloseBtn.addEventListener('click', () => setOpen(false));
    }

    if (aiClearBtn) {
      aiClearBtn.addEventListener('click', () => {
        history = [];
        saveHistory(history);
        renderMessages();
      });
    }

    async function sendAssistantMessage(text) {
      const trimmed = (text || '').trim();
      if (!trimmed) return;

      const priorTurns = history
        .filter((h) => !h.isError)
        .map((h) => ({ role: h.role === 'model' ? 'model' : 'user', text: h.text }));

      history.push({ role: 'user', text: trimmed });
      saveHistory(history);
      renderMessages();

      const thinkingBubble = document.createElement('div');
      thinkingBubble.className = 'ai-msg theirs';
      thinkingBubble.textContent = 'Thinking...';
      aiMessagesEl.appendChild(thinkingBubble);
      aiMessagesEl.scrollTop = aiMessagesEl.scrollHeight;

      aiInput.disabled = true;
      if (aiSendBtn) aiSendBtn.disabled = true;

      try {
        const data = await postJson('/api/ai-assistant', {
          message: trimmed,
          history: priorTurns,
          page: window.location.pathname,
        });
        history.push({ role: 'model', text: data.reply || 'Here is what I found.' });
        saveHistory(history);
      } catch (err) {
        history.push({ role: 'model', text: err.message || 'Unable to reach AI Assistant.', isError: true });
        saveHistory(history);
      } finally {
        aiInput.disabled = false;
        if (aiSendBtn) aiSendBtn.disabled = false;
        renderMessages();
        aiInput.focus();
      }
    }

    aiForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = aiInput.value;
      aiInput.value = '';
      sendAssistantMessage(val);
    });

    document.querySelectorAll('[data-ai-prompt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prompt = btn.getAttribute('data-ai-prompt') || '';
        sendAssistantMessage(prompt);
      });
    });

    try {
      if (sessionStorage.getItem(OPEN_KEY) === '1') {
        setOpen(true);
      } else {
        renderMessages();
      }
    } catch {
      renderMessages();
    }
  }

  // Subtle Scroll Reveal Observer
  const revealEls = document.querySelectorAll('[data-reveal]');
  if (revealEls.length > 0 && 'IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.documentElement.classList.add('reveal-enabled');
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08, rootMargin: '0px 0px -24px 0px' }
    );
    revealEls.forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.95) {
        el.classList.add('is-visible');
      } else {
        observer.observe(el);
      }
    });
  }

  // Expose helper globally if needed by inline triggers
  window.SEWAMITRA = { showToast, postJson };
})();
