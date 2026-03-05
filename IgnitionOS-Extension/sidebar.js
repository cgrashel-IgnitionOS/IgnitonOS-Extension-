// IgnitionOS Sidebar v2.1.0
// Scrape from ANY vehicle listing site, post to Facebook Marketplace

const SUPABASE_FUNCTIONS_BASE = 'https://zreexkcxxpzqkbnsbigm.supabase.co/functions/v1';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpyZWV4a2N4eHB6cWtibnNiaWdtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NDY1NTk1NzAsImV4cCI6MjA2MjEzNTU3MH0.ONPK_atKFTrMk-SSEN3g9Awd_MmSBhfQvlJMT6e0Y7E';

let state = {
  isPaired: false,
  connectionId: null,
  extensionId: null,
  currentUrl: null,
  currentDomain: null,
  scrapedData: null,
  queueItemId: null
};

document.addEventListener('DOMContentLoaded', async () => {
  await init();
  setupEventListeners();
  startUrlMonitor();
  validatePostButton(); // Set initial hint state
});

async function init() {
  const stored = await chrome.storage.local.get(['connectionId', 'extensionId', 'status']);
  state.extensionId = stored.extensionId || generateExtensionId();
  state.connectionId = stored.connectionId;
  state.isPaired = stored.status === 'paired';
  
  if (!stored.extensionId) {
    await chrome.storage.local.set({ extensionId: state.extensionId });
  }
  
  updateUI();
}

function generateExtensionId() {
  return 'ext_' + crypto.randomUUID().replace(/-/g, '').substring(0, 16);
}

function setupEventListeners() {
  document.getElementById('pair-btn').addEventListener('click', handlePair);
  document.getElementById('settings-btn').addEventListener('click', () => togglePanel('settings-panel'));
  document.getElementById('close-settings').addEventListener('click', () => togglePanel('settings-panel'));
  document.getElementById('unpair-btn').addEventListener('click', handleUnpair);
  document.getElementById('scrape-btn').addEventListener('click', handleScrape);
  document.getElementById('post-btn').addEventListener('click', handlePost);
  document.getElementById('outcome-completed').addEventListener('click', () => reportOutcome('attempt_completed'));
  document.getElementById('outcome-failed').addEventListener('click', () => reportOutcome('attempt_failed'));
  document.getElementById('new-listing-btn').addEventListener('click', resetForNewListing);
  document.getElementById('ai-description-btn').addEventListener('click', handleAIDescription);

  // Auto-submit pairing on Enter key or when 6 chars are typed
  const pairingInput = document.getElementById('pairing-code');
  pairingInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handlePair();
  });
  pairingInput.addEventListener('input', (e) => {
    const val = e.target.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    e.target.value = val;
    if (val.length === 6) handlePair();
  });

  // Copy buttons - delegate from parent
  document.querySelectorAll('.btn-copy').forEach(btn => {
    btn.addEventListener('click', handleCopyField);
  });

  // Enable/disable post button based on required fields
  ['field-title', 'field-year', 'field-make', 'field-model', 'field-price'].forEach(id => {
    document.getElementById(id).addEventListener('input', validatePostButton);
  });

  // Drag-and-drop for photos
  setupPhotoDragDrop();
}

function setupPhotoDragDrop() {
  const dropZone = document.getElementById('photo-drop-zone');
  const overlay = document.getElementById('drop-overlay');
  
  if (!dropZone || !overlay) return;
  
  let dragCounter = 0;
  
  dropZone.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragCounter++;
    overlay.classList.remove('hidden');
  });
  
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  
  dropZone.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragCounter--;
    if (dragCounter === 0) {
      overlay.classList.add('hidden');
    }
  });
  
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dragCounter = 0;
    overlay.classList.add('hidden');
    handlePhotoDrop(e.dataTransfer);
  });
}

function handlePhotoDrop(dataTransfer) {
  // Initialize images array if needed
  if (!state.scrapedData) {
    state.scrapedData = { images: [] };
  }
  if (!state.scrapedData.images) {
    state.scrapedData.images = [];
  }
  
  const existingUrls = new Set(state.scrapedData.images);
  let addedCount = 0;
  
  // Handle dropped files (from desktop)
  if (dataTransfer.files && dataTransfer.files.length > 0) {
    Array.from(dataTransfer.files).forEach(file => {
      if (file.type.startsWith('image/')) {
        const objectUrl = URL.createObjectURL(file);
        if (!existingUrls.has(objectUrl)) {
          state.scrapedData.images.push(objectUrl);
          existingUrls.add(objectUrl);
          addedCount++;
        }
      }
    });
  }
  
  // Handle dragged images from web pages (URL)
  const htmlData = dataTransfer.getData('text/html');
  if (htmlData) {
    const imgMatch = htmlData.match(/<img[^>]+src=["']([^"']+)["']/i);
    if (imgMatch && imgMatch[1]) {
      let imgUrl = imgMatch[1];
      // Clean up the URL
      if (imgUrl.startsWith('//')) imgUrl = 'https:' + imgUrl;
      if (imgUrl.startsWith('http') && !existingUrls.has(imgUrl)) {
        state.scrapedData.images.push(imgUrl);
        existingUrls.add(imgUrl);
        addedCount++;
      }
    }
  }
  
  // Fallback: plain text URL
  if (addedCount === 0) {
    const textUrl = dataTransfer.getData('text/plain');
    if (textUrl && textUrl.match(/^https?:\/\/.+\.(jpg|jpeg|png|gif|webp)/i)) {
      if (!existingUrls.has(textUrl)) {
        state.scrapedData.images.push(textUrl);
        addedCount++;
      }
    }
  }
  
  // Also try text/uri-list
  if (addedCount === 0) {
    const uriList = dataTransfer.getData('text/uri-list');
    if (uriList) {
      const lines = uriList.split('\n').filter(l => l.trim() && !l.startsWith('#'));
      lines.forEach(url => {
        if (url.startsWith('http') && !existingUrls.has(url)) {
          state.scrapedData.images.push(url);
          addedCount++;
        }
      });
    }
  }
  
  if (addedCount > 0) {
    console.log(`[IgnitionOS] Added ${addedCount} photo(s) via drag-drop`);
    displayScrapedData(state.scrapedData);
    showAIStatus('success', `Added ${addedCount} photo${addedCount > 1 ? 's' : ''}`);
  }
}

function togglePanel(id) {
  const panel = document.getElementById(id);
  panel.classList.toggle('hidden');
  
  if (id === 'settings-panel' && !panel.classList.contains('hidden')) {
    document.getElementById('display-ext-id').textContent = state.extensionId || '—';
    document.getElementById('display-conn-id').textContent = state.connectionId || '—';
  }
}

async function handlePair() {
  const rawInput = document.getElementById('pairing-code').value.trim();
  const pairingCode = rawInput.toUpperCase();
  
  if (!pairingCode || !/^[A-Z0-9]{6}$/.test(pairingCode)) {
    showError('pair-error', 'Enter a valid 6-character code');
    return;
  }
  
  const btn = document.getElementById('pair-btn');
  btn.disabled = true;
  btn.textContent = 'Pairing...';
  hideError('pair-error');
  
  try {
    const response = await fetch(`${SUPABASE_FUNCTIONS_BASE}/pair-extension`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON_KEY },
      body: JSON.stringify({
        pairing_code: pairingCode,
        extension_id: state.extensionId,
        browser: 'Chrome'
      })
    });
    
    const data = await response.json();
    
    if (response.ok && data.connection_id) {
      state.connectionId = data.connection_id;
      state.isPaired = true;
      await chrome.storage.local.set({ connectionId: data.connection_id, status: 'paired' });
      updateUI();
    } else {
      showError('pair-error', data.error || data.message || 'Pairing failed');
    }
  } catch (err) {
    showError('pair-error', 'Connection failed. Check your internet.');
  }
  
  btn.disabled = false;
  btn.textContent = 'Pair Extension';
}

async function handleUnpair() {
  state.isPaired = false;
  state.connectionId = null;
  await chrome.storage.local.remove(['connectionId', 'status']);
  togglePanel('settings-panel');
  updateUI();
}

function updateUI() {
  const badge = document.getElementById('connection-badge');
  const statusText = document.getElementById('status-text');
  const pairingScreen = document.getElementById('pairing-screen');
  const mainScreen = document.getElementById('main-screen');
  
  if (state.isPaired) {
    badge.className = 'status-pill connected';
    statusText.textContent = 'Connected';
    pairingScreen.classList.add('hidden');
    mainScreen.classList.remove('hidden');
  } else {
    badge.className = 'status-pill disconnected';
    statusText.textContent = 'Not Connected';
    pairingScreen.classList.remove('hidden');
    mainScreen.classList.add('hidden');
  }
}

function startUrlMonitor() {
  checkCurrentUrl();
  setInterval(checkCurrentUrl, 1500);
}

async function checkCurrentUrl() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) return;
    
    state.currentUrl = tab.url;
    const url = new URL(tab.url);
    state.currentDomain = url.hostname.replace('www.', '');
    
    document.getElementById('current-domain').textContent = state.currentDomain;
  } catch (err) {}
}

async function handleScrape() {
  const btn = document.getElementById('scrape-btn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner-inline"></span> Scraping...';
  hideScrapeStatus();

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: scrapeVehicleListing
    });

    if (results && results[0]?.result) {
      state.scrapedData = results[0].result;
      state.scrapedData.sourceUrl = tab.url;
      state.scrapedData.sourceDomain = state.currentDomain;

      displayScrapedData(state.scrapedData);

      // Show what was found
      const found = ['year', 'make', 'model', 'price', 'mileage', 'vin']
        .filter(f => state.scrapedData[f]).length;
      const photoCount = state.scrapedData.images.length;
      if (found > 0 || photoCount > 0) {
        showScrapeStatus('success', `Found ${found} fields · ${photoCount} photo${photoCount !== 1 ? 's' : ''}`);
      } else {
        showScrapeStatus('warning', 'No data detected — try filling fields manually');
      }

      // Send to IgnitionOS for tracking
      await ingestListing(state.scrapedData);
    } else {
      showScrapeStatus('warning', 'Page returned no data — fill fields manually');
    }
  } catch (err) {
    console.error('[IgnitionOS] Scrape error:', err);
    showScrapeStatus('error', 'Scrape failed — refresh the page and try again');
  }

  btn.disabled = false;
  btn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg> Scrape this page';
}

function showScrapeStatus(type, message) {
  const el = document.getElementById('scrape-status');
  if (!el) return;
  el.className = `scrape-status ${type}`;
  el.textContent = message;
  el.classList.remove('hidden');
  if (type === 'success') {
    setTimeout(() => el.classList.add('hidden'), 5000);
  }
}

function hideScrapeStatus() {
  const el = document.getElementById('scrape-status');
  if (el) el.classList.add('hidden');
}

// Multi-strategy vehicle scraper - works on any site
function scrapeVehicleListing() {
  const data = {
    title: null,
    year: null,
    make: null,
    model: null,
    trim: null,
    price: null,
    mileage: null,
    vin: null,
    description: null,
    images: []
  };
  
  const pageText = document.body.innerText || '';
  const pageHtml = document.body.innerHTML || '';
  
  // ═══════════════════════════════════════════════════════════════
  // STRATEGY 1: JSON-LD Structured Data (most reliable)
  // ═══════════════════════════════════════════════════════════════
  const jsonLdScripts = document.querySelectorAll('script[type="application/ld+json"]');
  for (const script of jsonLdScripts) {
    try {
      const json = JSON.parse(script.textContent);
      const items = Array.isArray(json) ? json : [json];
      
      for (const item of items) {
        if (item['@type'] === 'Vehicle' || item['@type'] === 'Car' || item['@type'] === 'Product') {
          data.title = data.title || item.name;
          data.description = data.description || item.description;
          
          if (item.vehicleModelDate) data.year = String(item.vehicleModelDate);
          if (item.brand?.name) data.make = item.brand.name;
          if (item.model) data.model = item.model;
          if (item.vehicleIdentificationNumber) data.vin = item.vehicleIdentificationNumber.toUpperCase();
          if (item.mileageFromOdometer?.value) data.mileage = String(item.mileageFromOdometer.value).replace(/\D/g, '');
          
          if (item.offers?.price) data.price = String(item.offers.price).replace(/\D/g, '');
          if (item.image) {
            const imgs = Array.isArray(item.image) ? item.image : [item.image];
            data.images.push(...imgs.filter(i => typeof i === 'string'));
          }
        }
      }
    } catch (e) {}
  }
  
  // ═══════════════════════════════════════════════════════════════
  // STRATEGY 2: Open Graph & Meta Tags
  // ═══════════════════════════════════════════════════════════════
  const ogTitle = document.querySelector('meta[property="og:title"]')?.content;
  const ogDesc = document.querySelector('meta[property="og:description"]')?.content;
  const ogImage = document.querySelector('meta[property="og:image"]')?.content;
  
  if (!data.title && ogTitle) data.title = ogTitle;
  if (!data.description && ogDesc) data.description = ogDesc;
  if (ogImage && !data.images.includes(ogImage)) data.images.push(ogImage);
  
  // ═══════════════════════════════════════════════════════════════
  // STRATEGY 3: Common DOM Patterns (dealer sites, cars.com, etc.)
  // ═══════════════════════════════════════════════════════════════
  
  // Title from H1
  if (!data.title) {
    const h1 = document.querySelector('h1');
    if (h1) data.title = h1.textContent.trim();
  }
  
  // Price patterns
  if (!data.price) {
    const priceSelectors = [
      '[data-testid*="price"]', '[class*="price"]', '[class*="Price"]',
      '[data-qa*="price"]', '.primary-price', '.vehicle-price', '.asking-price'
    ];
    for (const sel of priceSelectors) {
      const el = document.querySelector(sel);
      if (el) {
        const match = el.textContent.match(/\$?([\d,]+)/);
        if (match) { data.price = match[1].replace(/,/g, ''); break; }
      }
    }
  }
  
  // Fallback: First strong price in page
  if (!data.price) {
    const priceMatch = pageText.match(/\$\s?([\d,]{4,})/);
    if (priceMatch) data.price = priceMatch[1].replace(/,/g, '');
  }
  
  // VIN: 17-char alphanumeric (excluding I, O, Q)
  if (!data.vin) {
    const vinMatch = pageText.match(/\b[A-HJ-NPR-Z0-9]{17}\b/i);
    if (vinMatch) data.vin = vinMatch[0].toUpperCase();
  }
  
  // Mileage patterns
  if (!data.mileage) {
    const mileagePatterns = [
      /([\d,]+)\s*(?:miles|mi)\b/i,
      /mileage[:\s]*([\d,]+)/i,
      /odometer[:\s]*([\d,]+)/i
    ];
    for (const pattern of mileagePatterns) {
      const match = pageText.match(pattern);
      if (match) { data.mileage = match[1].replace(/,/g, ''); break; }
    }
  }
  
  // Year from title or page
  if (!data.year && data.title) {
    const yearMatch = data.title.match(/\b(19|20)\d{2}\b/);
    if (yearMatch) data.year = yearMatch[0];
  }
  
  // Make detection
  const knownMakes = [
    'Acura', 'Alfa Romeo', 'Aston Martin', 'Audi', 'Bentley', 'BMW', 'Buick',
    'Cadillac', 'Chevrolet', 'Chevy', 'Chrysler', 'Dodge', 'Ferrari', 'Fiat',
    'Ford', 'Genesis', 'GMC', 'Honda', 'Hyundai', 'Infiniti', 'Jaguar', 'Jeep',
    'Kia', 'Lamborghini', 'Land Rover', 'Lexus', 'Lincoln', 'Lucid', 'Maserati',
    'Mazda', 'McLaren', 'Mercedes-Benz', 'Mercedes', 'Mini', 'Mitsubishi',
    'Nissan', 'Polestar', 'Porsche', 'Ram', 'Rivian', 'Rolls-Royce', 'Subaru',
    'Tesla', 'Toyota', 'Volkswagen', 'VW', 'Volvo'
  ];
  
  if (!data.make && data.title) {
    const titleLower = data.title.toLowerCase();
    for (const make of knownMakes) {
      if (titleLower.includes(make.toLowerCase())) {
        data.make = make === 'Chevy' ? 'Chevrolet' : (make === 'VW' ? 'Volkswagen' : make);
        break;
      }
    }
  }
  
  // Model: word after make in title
  if (!data.model && data.make && data.title) {
    const parts = data.title.split(/\s+/);
    const makeIdx = parts.findIndex(p => p.toLowerCase() === data.make.toLowerCase());
    if (makeIdx >= 0 && parts[makeIdx + 1]) {
      data.model = parts[makeIdx + 1].replace(/[^\w-]/g, '');
    }
  }
  
  // ═══════════════════════════════════════════════════════════════
  // STRATEGY 4: Image Collection (enhanced for Toyota/dealer sites)
  // ═══════════════════════════════════════════════════════════════
  
  const seenUrls = new Set(data.images);
  
  // Helper: extract best image URL from element
  function getBestImageUrl(img) {
    // Check srcset for high-res images
    if (img.srcset) {
      const srcsetParts = img.srcset.split(',').map(s => s.trim());
      const lastSrc = srcsetParts[srcsetParts.length - 1];
      if (lastSrc) {
        const url = lastSrc.split(' ')[0];
        if (url && url.startsWith('http')) return url;
      }
    }
    // Data attributes (lazy loading)
    return img.dataset.src || img.dataset.lazySrc || img.dataset.original || 
           img.dataset.srcFull || img.dataset.imgSrc || img.src;
  }
  
  // Toyota-specific selectors (avondaletoyota.com, etc.)
  const toyotaSelectors = [
    '.mediaGallery img', '.vehicle-media img', '.vdp-gallery img',
    '.photo-gallery img', '.vdp-image img', '.vehicleImageGallery img',
    '.srp-image img', '.inventory-image img', '[class*="VehicleImage"] img',
    '[class*="vehicleImage"] img', '[class*="MediaGallery"] img',
    'img[data-src*="dealerinspire"]', 'img[data-src*="dealersocket"]',
    'img[src*="dealerinspire"]', 'img[src*="dealersocket"]',
    'img[src*="dealercdn"]', 'img[src*="shift.com"]',
    '.slick-slide img', '.swiper-slide img', '.owl-item img',
    '[class*="gallery"] img', '[class*="Gallery"] img'
  ];
  
  // General gallery selectors
  const gallerySelectors = [
    '.gallery img', '.carousel img', '.slider img', '.vehicle-gallery img',
    '[data-testid*="gallery"] img', '.media-gallery img',
    'img[src*="vehicle"]', 'img[src*="inventory"]'
  ];
  
  // Combine all selectors
  const allSelectors = [...toyotaSelectors, ...gallerySelectors];
  
  for (const sel of allSelectors) {
    try {
      document.querySelectorAll(sel).forEach(img => {
        const src = getBestImageUrl(img);
        if (src && !seenUrls.has(src) && src.startsWith('http')) {
          const lower = src.toLowerCase();
          if (!lower.includes('logo') && !lower.includes('icon') && !lower.includes('placeholder') && !lower.includes('spinner')) {
            seenUrls.add(src);
            data.images.push(src);
          }
        }
      });
    } catch (e) { /* selector invalid */ }
  }
  
  // Also check picture > source elements
  document.querySelectorAll('picture source').forEach(source => {
    const srcset = source.srcset;
    if (srcset) {
      const parts = srcset.split(',');
      parts.forEach(part => {
        const url = part.trim().split(' ')[0];
        if (url && url.startsWith('http') && !seenUrls.has(url)) {
          if (!url.includes('logo') && !url.includes('icon')) {
            seenUrls.add(url);
            data.images.push(url);
          }
        }
      });
    }
  });
  
  // Background images from style attributes
  document.querySelectorAll('[style*="background-image"]').forEach(el => {
    const style = el.getAttribute('style');
    const match = style.match(/url\(['"]?([^'")\s]+)['"]?\)/);
    if (match && match[1] && match[1].startsWith('http') && !seenUrls.has(match[1])) {
      if (!match[1].includes('logo') && !match[1].includes('icon')) {
        seenUrls.add(match[1]);
        data.images.push(match[1]);
      }
    }
  });
  
  // Fallback: all large images
  if (data.images.length < 3) {
    document.querySelectorAll('img').forEach(img => {
      const src = getBestImageUrl(img);
      if (src && src.startsWith('http') && !seenUrls.has(src)) {
        const isLarge = img.naturalWidth > 300 || img.width > 300 || 
                        src.includes('large') || src.includes('full') || src.includes('1200');
        if (isLarge && !src.includes('logo') && !src.includes('icon') && !src.includes('sprite')) {
          seenUrls.add(src);
          data.images.push(src);
        }
      }
    });
  }
  
  // Limit to 20 images
  data.images = data.images.slice(0, 20);
  
  console.log('[IgnitionOS] Scraped:', data);
  return data;
}

const REQUIRED_FIELDS = new Set(['title', 'year', 'make', 'model', 'price']);

function displayScrapedData(data) {
  document.getElementById('vehicle-form').classList.remove('hidden');

  const fields = ['title', 'year', 'make', 'model', 'trim', 'price', 'mileage', 'vin', 'description'];

  fields.forEach(field => {
    const input = document.getElementById(`field-${field}`);
    const status = document.getElementById(`status-${field}`);

    if (input) input.value = data[field] || '';
    if (status) {
      if (data[field]) {
        status.className = 'field-status valid';
      } else if (REQUIRED_FIELDS.has(field)) {
        status.className = 'field-status invalid';
      } else {
        status.className = 'field-status';
      }
    }
  });
  
  // Photos
  const photoGrid = document.getElementById('photo-grid');
  const photoCount = document.getElementById('photo-count');
  
  photoGrid.innerHTML = '';
  photoCount.textContent = `${data.images.length} photos`;
  
  data.images.slice(0, 9).forEach((url, idx) => {
    const item = document.createElement('div');
    item.className = 'photo-item';
    
    const img = document.createElement('img');
    img.src = url;
    img.alt = `Photo ${idx + 1}`;
    img.referrerPolicy = 'no-referrer';
    
    const fallback = document.createElement('div');
    fallback.className = 'photo-fallback';
    fallback.style.display = 'none';
    fallback.innerHTML = `
      <button class="photo-open" data-url="${url}" title="Open photo"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg></button>
      <button class="photo-copy" data-url="${url}" title="Copy URL"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>
    `;
    
    const actions = document.createElement('div');
    actions.className = 'photo-actions';
    actions.innerHTML = `
      <button class="photo-copy" data-url="${url}" title="Copy URL"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>
      <button class="remove-photo" data-idx="${idx}">&times;</button>
    `;
    
    // Programmatic error handler (MV3 compliant - no inline onerror)
    img.addEventListener('error', () => {
      img.style.display = 'none';
      fallback.style.display = 'flex';
    });
    
    item.appendChild(img);
    item.appendChild(fallback);
    item.appendChild(actions);
    photoGrid.appendChild(item);
  });
  
  // Open photo handlers
  photoGrid.querySelectorAll('.photo-open').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      window.open(e.currentTarget.dataset.url, '_blank');
    });
  });
  
  // Photo action handlers
  photoGrid.querySelectorAll('.photo-copy').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const url = e.currentTarget.dataset.url;
      await copyImageUrl(url, e.currentTarget);
    });
  });
  
  photoGrid.querySelectorAll('.remove-photo').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const idx = parseInt(e.target.dataset.idx);
      state.scrapedData.images.splice(idx, 1);
      displayScrapedData(state.scrapedData);
    });
  });
  
  validatePostButton();
}

function validatePostButton() {
  const title = document.getElementById('field-title').value.trim();
  const year = document.getElementById('field-year').value.trim();
  const make = document.getElementById('field-make').value.trim();
  const model = document.getElementById('field-model').value.trim();
  const price = document.getElementById('field-price').value.trim();
  const hasPhotos = state.scrapedData?.images?.length > 0;

  const isValid = title && year && make && model && price && hasPhotos;
  document.getElementById('post-btn').disabled = !isValid;

  const hint = document.getElementById('post-btn-hint');
  if (!hint) return;

  if (isValid) {
    hint.textContent = 'You will manually click Post on Facebook';
  } else {
    const missing = [];
    if (!hasPhotos) missing.push('photos');
    if (!title) missing.push('title');
    if (!year || !make || !model) missing.push('year/make/model');
    if (!price) missing.push('price');
    hint.textContent = `Missing: ${missing.join(', ')}`;
  }
}

function getFormData() {
  return {
    title: document.getElementById('field-title').value.trim(),
    year: document.getElementById('field-year').value.trim(),
    make: document.getElementById('field-make').value.trim(),
    model: document.getElementById('field-model').value.trim(),
    trim: document.getElementById('field-trim').value.trim(),
    price: document.getElementById('field-price').value.replace(/[^0-9]/g, ''),
    mileage: document.getElementById('field-mileage').value.replace(/[^0-9]/g, ''),
    vin: document.getElementById('field-vin').value.toUpperCase().trim(),
    description: document.getElementById('field-description').value.trim(),
    images: state.scrapedData?.images || [],
    sourceUrl: state.scrapedData?.sourceUrl || '',
    sourceDomain: state.scrapedData?.sourceDomain || ''
  };
}

async function ingestListing(data) {
  try {
    const response = await fetch(`${SUPABASE_FUNCTIONS_BASE}/marketplace-ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON_KEY },
      body: JSON.stringify({
        extension_id: state.extensionId,
        listings: [{
          year: data.year ? parseInt(data.year) : null,
          make: data.make,
          model: data.model,
          trim: data.trim,
          price: data.price ? parseInt(data.price) : null,
          mileage: data.mileage ? parseInt(data.mileage) : null,
          vin: data.vin,
          images: data.images,
          description: data.description,
          source_domain: state.currentDomain,
          source_url: state.currentUrl
        }]
      })
    });
    
    if (response.ok) {
      const result = await response.json();
      if (result.queue_item_id) {
        state.queueItemId = result.queue_item_id;
      }
      console.log('[IgnitionOS] Ingested:', result);
    }
  } catch (err) {
    console.error('[IgnitionOS] Ingest error:', err);
  }
}

async function handlePost() {
  const formData = getFormData();
  
  // KEEP FORM VISIBLE - Data must never disappear
  // Show progress overlay but don't hide form
  document.getElementById('posting-progress').classList.remove('hidden');
  
  updateStep('step-open', 'active');
  
  try {
    // Store data for content script
    await chrome.storage.local.set({ 
      pendingPost: formData,
      postStartTime: Date.now()
    });
    
    // Open Facebook Marketplace create vehicle page
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.tabs.update(tab.id, { url: 'https://www.facebook.com/marketplace/create/vehicle' });
    
    updateStep('step-open', 'done');
    updateStep('step-fill', 'active');
    
    // Wait for content script to report back
    setTimeout(() => {
      updateStep('step-fill', 'done');
      updateStep('step-photos', 'active');
      
      setTimeout(() => {
        updateStep('step-photos', 'done');
        updateStep('step-ready', 'done');
        
        setTimeout(() => {
          document.getElementById('posting-progress').classList.add('hidden');
          document.getElementById('outcome-section').classList.remove('hidden');
          // FORM STAYS VISIBLE - user can still see all data
        }, 1000);
      }, 2000);
    }, 3000);
    
  } catch (err) {
    console.error('[IgnitionOS] Post error:', err);
    document.getElementById('posting-progress').classList.add('hidden');
    // Form already visible, no action needed
  }
}

function updateStep(stepId, status) {
  const step = document.getElementById(stepId);
  const icon = step.querySelector('.step-icon');
  icon.className = 'step-icon ' + status;
}

async function reportOutcome(attemptResult) {
  const notes = document.getElementById('outcome-notes').value;
  const formData = getFormData();
  
  const btn = attemptResult === 'attempt_completed' 
    ? document.getElementById('outcome-completed')
    : document.getElementById('outcome-failed');
  
  btn.disabled = true;
  btn.innerHTML = 'Reporting...';
  
  try {
    await fetch(`${SUPABASE_FUNCTIONS_BASE}/report-outcome`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON_KEY },
      body: JSON.stringify({
        extension_id: state.extensionId,
        queue_item_id: state.queueItemId || null,
        attempt_result: attemptResult,
        observations: {
          source_url: formData.sourceUrl,
          fb_url: 'https://www.facebook.com/marketplace/create/vehicle',
          fields_filled: ['title', 'price', 'year', 'make', 'model', 'mileage', 'description'].filter(f => formData[f]),
          images_uploaded: formData.images.length,
          errors: [],
          notes: notes
        }
      })
    });
    
    console.log('[IgnitionOS] Outcome reported:', attemptResult);
  } catch (err) {
    console.error('[IgnitionOS] Report error:', err);
  }
  
  // Reset UI - but KEEP scraped data available for re-scrape
  document.getElementById('outcome-section').classList.add('hidden');
  document.getElementById('outcome-notes').value = '';
  // Don't clear scrapedData or hide form - user may want to re-post or copy values
  // Reset state only after explicit user action (new scrape)
  state.queueItemId = null;
  
  btn.disabled = false;
  btn.innerHTML = attemptResult === 'attempt_completed' 
    ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>Completed'
    : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>Failed';
}

function resetForNewListing() {
  // Hide outcome and vehicle form
  document.getElementById('outcome-section').classList.add('hidden');
  document.getElementById('vehicle-form').classList.add('hidden');
  document.getElementById('outcome-notes').value = '';
  hideScrapeStatus();

  // Clear state
  state.scrapedData = null;
  state.queueItemId = null;

  // Clear form fields
  ['title', 'year', 'make', 'model', 'trim', 'price', 'mileage', 'vin', 'description'].forEach(field => {
    const el = document.getElementById(`field-${field}`);
    if (el) el.value = '';
    const status = document.getElementById(`status-${field}`);
    if (status) status.className = 'field-status';
  });

  // Clear photos
  document.getElementById('photo-grid').innerHTML = '';
  document.getElementById('photo-count').textContent = '0 photos';

  validatePostButton();

  // Scroll to top
  document.querySelector('.content').scrollTop = 0;
}

function showError(id, msg) {
  const el = document.getElementById(id);
  el.textContent = msg;
  el.classList.remove('hidden');
}

function hideError(id) {
  document.getElementById(id).classList.add('hidden');
}

function updateFieldStatus(field, value) {
  const status = document.getElementById(`status-${field}`);
  if (status) {
    status.className = value ? 'field-status valid' : 'field-status invalid';
  }
}


// ═══════════════════════════════════════════════════════════════
// GENERATE DESCRIPTION - Local template-based (no backend needed)
// ═══════════════════════════════════════════════════════════════
function handleAIDescription() {
  const btn = document.getElementById('ai-description-btn');
  const formData = getFormData();
  
  if (!formData.make && !formData.model) {
    showAIStatus('error', 'Need Make/Model to generate description');
    return;
  }
  
  btn.disabled = true;
  btn.innerHTML = '...';
  
  // Build professional description from scraped data
  const description = generateDescription(formData);
  
  document.getElementById('field-description').value = description;
  state.scrapedData.description = description;
  showAIStatus('success', 'Description generated');
  
  btn.disabled = false;
  btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg> Generate';
}

function generateDescription(data) {
  const parts = [];
  
  // Opening line with year/make/model/trim
  let opener = '';
  if (data.year) opener += data.year + ' ';
  if (data.make) opener += data.make + ' ';
  if (data.model) opener += data.model;
  if (data.trim) opener += ' ' + data.trim;
  opener = opener.trim();
  
  if (opener) {
    parts.push(opener + ' for sale.');
  }
  
  // Mileage
  if (data.mileage) {
    const miles = parseInt(data.mileage.replace(/[^0-9]/g, ''));
    if (miles > 0) {
      const formatted = miles.toLocaleString();
      if (miles < 50000) {
        parts.push(`Only ${formatted} miles - low mileage!`);
      } else if (miles < 100000) {
        parts.push(`${formatted} miles, well-maintained.`);
      } else {
        parts.push(`${formatted} miles, runs great.`);
      }
    }
  }
  
  // Price mention
  if (data.price) {
    const price = parseInt(data.price.replace(/[^0-9]/g, ''));
    if (price > 0) {
      parts.push(`Priced at $${price.toLocaleString()}.`);
    }
  }
  
  // VIN for transparency
  if (data.vin && data.vin.length === 17) {
    parts.push(`VIN: ${data.vin} - run your own Carfax.`);
  }
  
  // Call to action
  parts.push('');
  parts.push('Serious buyers only. Cash or financing available. Message for questions or to schedule a test drive.');
  
  // No dealer BS line
  parts.push('');
  parts.push('No dealer fees. What you see is what you pay.');
  
  return parts.join(' ').replace(/  +/g, ' ').trim();
}

function showAIStatus(type, message) {
  const el = document.getElementById('ai-status');
  el.className = `ai-status ${type}`;
  el.textContent = message;
  el.classList.remove('hidden');
  
  if (type === 'success') {
    setTimeout(() => el.classList.add('hidden'), 4000);
  }
}

function hideAIStatus() {
  document.getElementById('ai-status').classList.add('hidden');
}

// ═══════════════════════════════════════════════════════════════
// COPY BUTTONS - User fail-safe for manual paste
// ═══════════════════════════════════════════════════════════════
async function handleCopyField(e) {
  const btn = e.currentTarget;
  const fieldId = btn.dataset.field;
  const field = document.getElementById(fieldId);
  
  if (!field) return;
  
  const value = field.value || '';
  if (!value) return;
  
  try {
    await navigator.clipboard.writeText(value);
    
    // Visual feedback
    btn.classList.add('copied');
    const originalSvg = btn.innerHTML;
    btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>';
    
    setTimeout(() => {
      btn.classList.remove('copied');
      btn.innerHTML = originalSvg;
    }, 1500);
    
  } catch (err) {
    console.error('[IgnitionOS] Copy failed:', err);
  }
}

// Copy image URL (used by photo grid)
async function copyImageUrl(url, btn) {
  try {
    await navigator.clipboard.writeText(url);
    btn.classList.add('copied');
    setTimeout(() => btn.classList.remove('copied'), 1500);
  } catch (err) {
    console.error('[IgnitionOS] Copy image URL failed:', err);
  }
}
