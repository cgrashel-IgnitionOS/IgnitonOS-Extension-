// IgnitionOS Content Script v2.1.0
// Handles Facebook Marketplace form prefill + image upload

(function() {
  'use strict';

  const MAX_WAIT_MS = 30000;
  const FIELD_DELAY_MS = 300;

  async function init() {
    console.log('[IgnitionOS] Content script loaded:', window.location.href);
    
    if (window.location.href.includes('marketplace/create/vehicle')) {
      await handleVehicleCreatePage();
    }
  }

  async function handleVehicleCreatePage() {
    const stored = await chrome.storage.local.get(['pendingPost']);
    
    if (!stored.pendingPost) {
      console.log('[IgnitionOS] No pending post data');
      return;
    }
    
    console.log('[IgnitionOS] Found pending post, waiting for form...');
    
    await waitForForm();
    await prefillForm(stored.pendingPost);
    await uploadImages(stored.pendingPost.images);
    
    await chrome.storage.local.remove(['pendingPost', 'postStartTime']);
    
    showNotification('Form prefilled! Review and click Post when ready.');
  }

  async function waitForForm() {
    const startTime = Date.now();
    
    return new Promise((resolve) => {
      const check = () => {
        // Look for any input that might be the title/year/price field
        const inputs = document.querySelectorAll('input, textarea');
        const hasForm = inputs.length > 5;
        
        if (hasForm) {
          console.log('[IgnitionOS] Form detected');
          setTimeout(resolve, 1000); // Extra wait for React to hydrate
          return;
        }
        
        if (Date.now() - startTime > MAX_WAIT_MS) {
          console.log('[IgnitionOS] Form wait timeout');
          resolve();
          return;
        }
        
        setTimeout(check, 500);
      };
      
      check();
    });
  }

  async function prefillForm(data) {
    console.log('[IgnitionOS] Prefilling form with:', data.title);
    
    const fieldMappings = [
      { value: data.title, labels: ['title', 'listing title'] },
      { value: data.price, labels: ['price'] },
      { value: data.year, labels: ['year'] },
      { value: data.make, labels: ['make', 'manufacturer'] },
      { value: data.model, labels: ['model'] },
      { value: data.mileage, labels: ['mileage', 'miles', 'odometer'] },
      { value: data.vin, labels: ['vin', 'vehicle identification'] },
      { value: data.description, labels: ['description', 'describe'] }
    ];
    
    for (const field of fieldMappings) {
      if (field.value) {
        await fillFieldByLabel(field.labels, field.value);
      }
    }
    
    // Try to fill trim if there's a field for it
    if (data.trim) {
      await fillFieldByLabel(['trim', 'variant'], data.trim);
    }
  }

  async function fillFieldByLabel(labels, value) {
    // Strategy 1: Find by aria-label
    for (const label of labels) {
      const input = document.querySelector(`input[aria-label*="${label}" i], textarea[aria-label*="${label}" i]`);
      if (input) {
        await setInputValue(input, value);
        console.log(`[IgnitionOS] Filled by aria-label: ${label}`);
        return true;
      }
    }
    
    // Strategy 2: Find by placeholder
    for (const label of labels) {
      const input = document.querySelector(`input[placeholder*="${label}" i], textarea[placeholder*="${label}" i]`);
      if (input) {
        await setInputValue(input, value);
        console.log(`[IgnitionOS] Filled by placeholder: ${label}`);
        return true;
      }
    }
    
    // Strategy 3: Find by nearby label text
    const allLabels = document.querySelectorAll('label, span, div');
    for (const labelEl of allLabels) {
      const text = labelEl.textContent.toLowerCase();
      for (const label of labels) {
        if (text.includes(label) && text.length < 50) {
          // Look for input near this label
          const parent = labelEl.closest('div');
          if (parent) {
            const input = parent.querySelector('input, textarea');
            if (input && !input.value) {
              await setInputValue(input, value);
              console.log(`[IgnitionOS] Filled by label text: ${label}`);
              return true;
            }
          }
        }
      }
    }
    
    return false;
  }

  async function setInputValue(element, value) {
    if (!element || !value) return;
    
    try {
      element.focus();
      element.select && element.select();
      
      // Use native setter to bypass React's controlled component
      const descriptor = Object.getOwnPropertyDescriptor(
        element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
        'value'
      );
      
      if (descriptor && descriptor.set) {
        descriptor.set.call(element, value);
      } else {
        element.value = value;
      }
      
      // Trigger all possible events for React
      element.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
      element.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
      element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
      element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
      element.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
      
      await delay(FIELD_DELAY_MS);
    } catch (err) {
      console.error('[IgnitionOS] setInputValue error:', err);
    }
  }

  async function uploadImages(imageUrls) {
    if (!imageUrls || imageUrls.length === 0) {
      console.log('[IgnitionOS] No images to upload');
      return;
    }
    
    console.log(`[IgnitionOS] Attempting to upload ${imageUrls.length} images`);
    
    // Find the file input
    const fileInput = document.querySelector('input[type="file"][accept*="image"]');
    
    if (!fileInput) {
      console.log('[IgnitionOS] No file input found, images require manual upload');
      showWarning(`${imageUrls.length} images require manual upload`);
      return;
    }
    
    const files = [];
    const failedUrls = [];
    
    for (let i = 0; i < Math.min(imageUrls.length, 10); i++) {
      const url = imageUrls[i];
      try {
        const file = await fetchImageAsFile(url, `vehicle_${i + 1}.jpg`);
        if (file) {
          files.push(file);
        } else {
          failedUrls.push(url);
        }
      } catch (err) {
        console.error(`[IgnitionOS] Failed to fetch image ${i}:`, err);
        failedUrls.push(url);
      }
    }
    
    if (files.length > 0) {
      const dataTransfer = new DataTransfer();
      files.forEach(file => dataTransfer.items.add(file));
      fileInput.files = dataTransfer.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      console.log(`[IgnitionOS] Uploaded ${files.length} images`);
    }
    
    if (failedUrls.length > 0) {
      showWarning(`${failedUrls.length} images require manual upload (CORS blocked)`);
    }
  }

  async function fetchImageAsFile(url, filename) {
    try {
      const response = await fetch(url, { mode: 'cors' });
      if (!response.ok) throw new Error('Fetch failed');
      
      const blob = await response.blob();
      return new File([blob], filename, { type: blob.type || 'image/jpeg' });
    } catch (err) {
      // CORS error - can't fetch cross-origin images
      console.log(`[IgnitionOS] CORS blocked for: ${url.substring(0, 50)}...`);
      return null;
    }
  }

  function showNotification(message) {
    removeExisting('ignitionos-notification');
    
    const el = document.createElement('div');
    el.id = 'ignitionos-notification';
    el.innerHTML = `
      <div style="
        position: fixed;
        top: 20px;
        right: 20px;
        background: linear-gradient(135deg, #2F81F7 0%, #1F6FEB 100%);
        color: white;
        padding: 16px 24px;
        border-radius: 12px;
        font-family: -apple-system, BlinkMacSystemFont, sans-serif;
        font-size: 14px;
        font-weight: 500;
        z-index: 999999;
        box-shadow: 0 8px 32px rgba(0,0,0,0.3);
        display: flex;
        align-items: center;
        gap: 12px;
        animation: slideIn 0.3s ease;
      ">
        <span style="font-size: 20px;">&#10003;</span>
        <span>${message}</span>
      </div>
      <style>
        @keyframes slideIn {
          from { transform: translateX(100px); opacity: 0; }
          to { transform: translateX(0); opacity: 1; }
        }
      </style>
    `;
    
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 6000);
  }

  function showWarning(message) {
    removeExisting('ignitionos-warning');
    
    const el = document.createElement('div');
    el.id = 'ignitionos-warning';
    el.innerHTML = `
      <div style="
        position: fixed;
        top: 80px;
        right: 20px;
        background: #D29922;
        color: white;
        padding: 12px 20px;
        border-radius: 10px;
        font-family: -apple-system, BlinkMacSystemFont, sans-serif;
        font-size: 13px;
        z-index: 999998;
        box-shadow: 0 4px 16px rgba(0,0,0,0.2);
      ">
        &#9888; ${message}
      </div>
    `;
    
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 8000);
  }

  function removeExisting(id) {
    const existing = document.getElementById(id);
    if (existing) existing.remove();
  }

  function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // Initialize
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
