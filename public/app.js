(function(){
  const form = document.getElementById('ackForm');
  const alertBox = document.getElementById('alert');
  const successPanel = document.getElementById('successPanel');
  const downloadBtn = document.getElementById('downloadBtn');
  const submitBtn = document.getElementById('submitBtn');
  const btnText = document.getElementById('btnText');
  const ackCb = document.getElementById('ackCb');
  const icInput = document.getElementById('icInput');
  const icError = document.getElementById('icError');

  // Prefill from query params (optional convenience)
  const params = new URLSearchParams(location.search);
  ['name','email','ic'].forEach(key => {
    const v = params.get(key);
    if(v){
      const el = form.querySelector(`[name="${key}"]`);
      if(el){ el.value = v; }
    }
  });

  function showAlert(msg, ok=false){
    alertBox.textContent = msg;
    alertBox.className = 'alert' + (ok ? ' ok' : '');
    alertBox.style.display = 'block';
  }
  function hideAlert(){
    alertBox.style.display = 'none';
  }
  function setLoading(state){
    submitBtn.disabled = !!state;
    btnText.textContent = state ? 'Submitting...' : 'Submit & Get Link';
  }

  // IC input mask: XXXXXX-XX-XXXX and inline error
  function formatIC(value){
    const digits = (value || '').replace(/\D/g, '').slice(0, 12); // only numbers, max 12
    let out = digits;
    if (digits.length > 6) out = digits.slice(0,6) + '-' + digits.slice(6);
    if (digits.length > 8) out = out.slice(0,9) + '-' + out.slice(9);
    return out;
  }
  function validateIC(){
    const dlen = icInput.value.replace(/\D/g,'').length;
    const ok = dlen === 12;
    icError.style.display = ok ? 'none' : 'block';
    return ok;
  }
  icInput.addEventListener('input', () => {
    icInput.value = formatIC(icInput.value);
    validateIC();
  });
  icInput.addEventListener('blur', validateIC);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAlert();

    // Validate IC required
    if(!validateIC()){
      icInput.focus();
      showAlert('Please correct the IC / ID number.', false);
      return;
    }

    setLoading(true);

    const formData = new FormData(form);
    const payload = {
      name: (formData.get('name')||'').toString().trim(),
      ic: (formData.get('ic')||'').toString().trim(),
      email: (formData.get('email')||'').toString().trim(),
      program: 'Semicon',
      batch: '',
      acknowledge: ackCb.checked === true,
      signatureDataUrl: null
    };

    if(!payload.name || !payload.email){
      showAlert('Please complete required fields (Name & Email).');
      setLoading(false);
      return;
    }
    if(!payload.acknowledge){
      showAlert('Please tick the acknowledgment checkbox.');
      setLoading(false);
      return;
    }

    try {
      const resp = await fetch('/ack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await resp.json();
      if(!json.ok){
        showAlert(json.message || 'Submission failed.');
        setLoading(false);
        return;
      }
      form.style.display = 'none';
      successPanel.style.display = 'block';
      downloadBtn.href = json.downloadUrl;
      showAlert('Acknowledgment saved. Your link is ready below.', true);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch(err){
      showAlert('Network error. Please try again.');
    } finally {
      setLoading(false);
    }
  });
})();