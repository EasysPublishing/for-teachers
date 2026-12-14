(async () => {
  const [books, catalog, events, popup, roadmap] = await Promise.all([
    fetch('data/books.json').then(r => r.json()),
    fetch('data/catalog.json').then(r => r.json()),
    fetch('data/events.json').then(r => r.json()).catch(() => []),
    fetch('data/popup.json').then(r => r.json()).catch(() => null),
    fetch('data/roadmap.json').then(r => r.json()).catch(() => null)
  ]);

  // ===== 구글 시트 읽기 (실패하면 data/sheet.csv 저장본 사용) =====
  const SHEET_ID = '1cY6eA1RxaW1QvGBvf4cgAxRxbXsu7xGXUi7sFs3wua0';
  const SHEET_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&headers=1&gid=1259743210`;

  function parseCSV(text) {
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') q = false;
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else if (c !== '\r') cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  async function loadSheet() {
    for (const url of [SHEET_URL, 'data/sheet.csv']) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const rows = parseCSV(await res.text());
        const head = (rows.shift() || []).map(h => h.replace(/\s+/g, ''));
        const col = word => head.findIndex(h => h.includes(word));
        const c = { series: col('시리즈'), cat: col('분야'), title: col('도서명'), date: col('출간일'),
                    show: col('노출'), practice: col('실습'), lecture: col('강의'), info: col('판권'),
                    cover: col('표지이미지'), desc: col('소개'), preview: col('미리보기'), cover3d: col('입체표지'), newCat: col('새분야승인'), notify: col('출간알림') };
        if (c.title < 0 || c.practice < 0) continue;
        const get = (r, i) => (i < 0 ? '' : (r[i] || '').trim());
        return rows.map(r => Object.fromEntries(Object.entries(c).map(([k, i]) => [k, get(r, i)])))
                   .filter(r => r.title);
      } catch (e) { /* 다음 주소 시도 */ }
    }
    return [];
  }

  // 시트 내용을 도서 정보에 합치기
  const bookKey = t => t.replace(/\s+/g, '');
  const sheet = await loadSheet();
  const hidden = new Set();
  const SERIES = { 'Do it!': 'doit', '된다!': 'doenda', '단행본': 'standalone' };
  // '2026.12.4'처럼 적어도 '2026-12-04'로 통일
  const toDate = v => {
    const m = /^(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(v);
    return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : v;
  };
  const link = v => (/^https?:\/\//i.test(v) ? v : '');
  const added = []; // 시트에만 새로 추가한 책
  sheet.forEach(r => {
    const id = bookKey(r.title);
    if (r.show.toUpperCase() === 'N') { hidden.add(id); return; }
    if (!books[id]) {
      books[id] = { title: r.title, cover: '', description: '' };
      added.push({ id, r });
    }
    const book = books[id];
    if (r.date) book.date = toDate(r.date);
    if (link(r.cover)) book.cover = r.cover;
    if (link(r.cover3d)) book.cover3d = r.cover3d;
    if (r.desc) book.description = r.desc;
    if (link(r.preview)) book.previewUrl = r.preview;
    book.notifyUrl = link(r.notify);
    book.practice = link(r.practice);
    book.lecture = link(r.lecture);
    book.info = link(r.info);
  });
  // 새 책은 해당 시리즈·분야 맨 앞에 시트에 적은 순서대로. 분야가 여러 개면 '/'로 구분
  added.reverse().forEach(({ id, r }) => {
    const series = SERIES[r.series];
    if (series === 'standalone') catalog.standalone.unshift(id);
    else if (series) {
      (r.cat || '기타').split('/').map(n => n.trim()).filter(Boolean).forEach(name => {
        let cat = catalog[series].find(x => x.name === name);
        if (!cat) {
          // 없는 분야는 오타일 수 있으므로 시트에서 '새 분야 승인'이 Y일 때만 만듦
          if (r.newCat.toUpperCase() !== 'Y') return;
          cat = { id: name, name, books: [] };
          catalog[series].push(cat);
        }
        cat.books.unshift(id);
      });
    }
  });
  catalog.standalone = catalog.standalone.filter(id => !hidden.has(id));
  ['doit', 'doenda'].forEach(s => catalog[s].forEach(c => c.books = c.books.filter(id => !hidden.has(id))));

  const state = {
    series: 'doit',
    filters: { doit: 'all', doenda: 'all' },
    query: ''
  };

  const $tabs    = document.getElementById('series-tabs');
  const $filters = document.getElementById('filters');
  const $content = document.getElementById('series-content');
  const $search  = document.getElementById('search');
  const $noResult = document.getElementById('no-result');
  const $overlay = document.getElementById('modal-overlay');

  // 검색 정규화: 소문자 + 공백 제거 ("유니티 6" === "유니티6")
  const normalize = s => s.toLowerCase().replace(/\s+/g, '');

  // 오늘 날짜(로컬) 기준 이벤트 종료 여부 — endDate 당일부터 종료
  const _now = new Date();
  const todayStr = `${_now.getFullYear()}-${String(_now.getMonth() + 1).padStart(2, '0')}-${String(_now.getDate()).padStart(2, '0')}`;
  const isEnded = e => !!(e.endDate && todayStr >= e.endDate);

  // 헤더 '○년 ○월 기준' 표기: 가장 최근에 등록된 도서의 addedAt(없으면 출간일 date) 연·월
  // 출간 예정(오늘 이후) 날짜는 제외
  const _latest = Object.values(books).map(b => b.addedAt || b.date || '').filter(d => d <= todayStr).sort().pop();
  const _m = /^(\d{4})-(\d{2})/.exec(_latest || '');
  if (_m) document.getElementById('as-of').textContent = `${_m[1]}년 ${Number(_m[2])}월`;

  // 출간 3개월 이내(오늘 기준) 도서에 '최신간' 배지 표시
  const _cut = new Date(_now.getFullYear(), _now.getMonth() - 3, _now.getDate());
  const newSinceStr = `${_cut.getFullYear()}-${String(_cut.getMonth() + 1).padStart(2, '0')}-${String(_cut.getDate()).padStart(2, '0')}`;
  const isNewBook = b => !!(b.date && b.date >= newSinceStr);
  // '출간 알림 링크'가 있고 출간일이 오늘 이후인 책만 '출간 예정' (출간일이 지나거나 링크를 지우면 '최신간'으로 바뀜)
  const isUpcoming = b => !!(b.notifyUrl && b.date && b.date > todayStr);

  // 텍스트 안의 'Do it!'만 .doit(Impact 글꼴)으로 감싸서 표시
  const setText = (el, text) => {
    el.textContent = '';
    String(text).split(/(Do it!)/).forEach(part => {
      if (part === 'Do it!') {
        const span = document.createElement('span');
        span.className = 'doit';
        span.textContent = part;
        el.append(span);
      } else if (part) {
        el.append(part);
      }
    });
  };

  // ===== 카드 생성 =====
  function createCard(bookId) {
    const book = books[bookId];
    if (!book) return null;
    const card = document.createElement('div');
    card.className = 'card';
    card.dataset.bookId = bookId;
    card.dataset.title = normalize(book.title);

    const img = document.createElement('img');
    img.src = book.cover;
    img.alt = book.title;
    img.loading = 'lazy';

    const title = document.createElement('div');
    title.className = 'card-title';
    setText(title, book.title.replace(/\+/g, '+\u200B'));  // 좁은 카드에서 + 뒤 줄바꿈 허용

    card.append(img, title);
    if (isNewBook(book)) {
      const badge = document.createElement('span');
      const soon = isUpcoming(book);
      badge.className = soon ? 'badge-new badge-soon' : 'badge-new';
      badge.textContent = soon ? '출간 예정' : '최신간';
      card.append(badge);
    }
    card.addEventListener('click', () => openModal(book));
    return card;
  }

  // ===== 카테고리 섹션 생성 =====
  function createCategorySection(cat) {
    const section = document.createElement('div');
    section.className = 'section';
    section.dataset.categoryId = cat.id;

    const header = document.createElement('div');
    header.className = 'section-header';
    const h2 = document.createElement('h2');
    h2.textContent = cat.name;
    const count = document.createElement('span');
    count.className = 'section-count';
    count.textContent = `${cat.books.length}권`;
    header.append(h2, count);

    const grid = document.createElement('div');
    grid.className = 'card-grid';
    cat.books.forEach(id => {
      const card = createCard(id);
      if (card) grid.appendChild(card);
    });

    section.append(header, grid);
    return section;
  }

  // ===== 필터 렌더 =====
  function renderFilters() {
    $filters.innerHTML = '';
    if (state.series === 'standalone') {
      $filters.style.display = 'none';
      return;
    }
    $filters.style.display = '';
    const cats = catalog[state.series];
    const activeFilter = state.filters[state.series];

    const allBtn = document.createElement('button');
    allBtn.className = 'filter-btn' + (activeFilter === 'all' ? ' active' : '');
    allBtn.textContent = '전체';
    allBtn.addEventListener('click', () => setFilter('all'));
    $filters.appendChild(allBtn);

    cats.forEach(cat => {
      const btn = document.createElement('button');
      btn.className = 'filter-btn' + (activeFilter === cat.id ? ' active' : '');
      btn.textContent = cat.name;
      btn.addEventListener('click', () => setFilter(cat.id));
      $filters.appendChild(btn);
    });
  }

  // ===== 컨텐츠 렌더 =====
  function renderContent() {
    $content.innerHTML = '';
    if (state.series === 'standalone') {
      // 단행본은 카테고리 없는 단일 그리드 (가짜 섹션으로 헤더 통일)
      const section = createCategorySection({
        id: '_standalone',
        icon: '📚',
        name: '단행본',
        books: catalog.standalone
      });
      $content.appendChild(section);
      return;
    }
    const cats = catalog[state.series];
    cats.forEach(cat => $content.appendChild(createCategorySection(cat)));
  }

  // ===== 이벤트 카드 / 컨텐츠 =====
  function createEventCard(evt) {
    const ended = isEnded(evt);
    const card = document.createElement('a');
    card.className = 'event-card' + (ended ? ' ended' : '');
    card.href = evt.link || '#';
    card.target = '_blank';
    card.rel = 'noopener';
    const poster = document.createElement('div');
    poster.className = 'event-card-poster';
    if (evt.cover) {
      poster.classList.add('has-cover');
      const img = document.createElement('img');
      img.className = 'event-book-cover';
      img.src = evt.cover;
      img.alt = evt.title;
      poster.appendChild(img);
    }
    const body = document.createElement('div');
    body.className = 'event-card-body';
    const title = document.createElement('div');
    title.className = 'event-card-title';
    setText(title, evt.title);
    const period = document.createElement('div');
    period.className = 'event-card-period';
    period.textContent = ended ? (evt.endedLabel || '종료된 이벤트') : (evt.period || '').replace(/^📅\s*/, '');
    body.append(title, period);
    card.append(poster, body);
    return card;
  }

  function eventSection(title, list, emptyMsg) {
    const section = document.createElement('div');
    section.className = 'section';
    const header = document.createElement('div');
    header.className = 'section-header';
    const h2 = document.createElement('h2');
    h2.textContent = title;
    const count = document.createElement('span');
    count.className = 'section-count';
    count.textContent = `${list.length}건`;
    header.append(h2, count);
    const grid = document.createElement('div');
    grid.className = 'card-grid event-grid';
    if (list.length) {
      list.forEach(e => grid.appendChild(createEventCard(e)));
    } else {
      const empty = document.createElement('p');
      empty.className = 'event-empty';
      empty.textContent = emptyMsg;
      grid.appendChild(empty);
    }
    section.append(header, grid);
    return section;
  }

  function renderEventContent() {
    $content.innerHTML = '';
    const active = events.filter(e => !isEnded(e));
    const ended = events.filter(e => isEnded(e));
    // 진행 중: 항상 표시(없으면 안내). 종료됨: 있을 때만 표시.
    $content.appendChild(eventSection('진행 중인 이벤트', active, '진행 중인 이벤트가 없습니다.'));
    if (ended.length) {
      $content.appendChild(eventSection('종료된 이벤트', ended, ''));
    }
  }

  // ===== 로드맵 (구성은 data/roadmap.json, 도서 정보·자료 링크는 기존 목록 그대로) =====
  const rm = { view: 'field', course: 0, track: 0, extraOpen: false };
  const _test = new URLSearchParams(location.search).has('roadmap');
  // 언어별 보기: data/roadmap.json 의 languagesPublic 이 true 이거나 테스트 주소일 때만 전환 버튼 표시
  const langOn = !!(roadmap && roadmap.languages && (roadmap.languagesPublic || _test));

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) setText(node, text);
    return node;
  };

  function choiceButton(label, active, onClick) {
    const btn = el('button', 'filter-btn' + (active ? ' active' : ''), label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', active);
    btn.addEventListener('click', onClick);
    return btn;
  }

  // 항목은 도서명 문자열 또는 { title, optional }. 목록에 없거나 숨긴 책은 건너뜀
  function roadmapBooks(items, ordered) {
    const list = el('div', 'rm-books' + (ordered ? ' ordered' : ''));
    items.forEach(item => {
      const id = bookKey(item.title || item);
      const card = !hidden.has(id) && createCard(id);
      if (!card) return;
      const title = card.querySelector('.card-title');
      setText(title, (item.optional ? '(선택) ' : '') + books[id].title.replace(/^(Do it!|된다!)\s*/, '').replace(/\+/g, '+\u200B'));
      list.appendChild(card);
    });
    return list;
  }

  function panel(title, ...children) {
    const section = el('section', 'rm-panel');
    if (title) section.appendChild(el('h3', '', title));
    section.append(...children);
    return section;
  }

  function renderRoadmap() {
    const isLang = rm.view === 'lang';
    const list = isLang ? roadmap.languages : roadmap.courses;
    const course = list[rm.course];
    const stageNames = ['입문', '기초 활용', '응용'];

    const $view = document.getElementById('rm-view');
    $view.hidden = !langOn;
    $view.innerHTML = '';
    [['field', '분야별'], ['lang', '언어별']].forEach(([view, label]) => $view.appendChild(choiceButton(label, rm.view === view, () => {
      if (rm.view === view) return;
      Object.assign(rm, { view, course: 0, track: 0, extraOpen: false });
      renderRoadmap();
    })));
    document.getElementById('rm-title').textContent = `${course.name} 로드맵`;

    $filters.innerHTML = '';
    $filters.style.display = '';
    list.forEach((c, i) => $filters.appendChild(choiceButton(c.name, i === rm.course, () => {
      Object.assign(rm, { course: i, track: 0, extraOpen: false });
      renderRoadmap();
    })));

    $content.innerHTML = '';
    if (course.tracks) {
      const tabs = el('div', 'rm-tracks');
      course.tracks.forEach((t, i) => tabs.appendChild(choiceButton(t.name, i === rm.track, () => {
        rm.track = i;
        renderRoadmap();
      })));
      const track = course.tracks[rm.track];
      $content.append(
        panel('1. 공통 기초', roadmapBooks(course.common, course.commonOrdered)),
        panel('2. 갈래를 고르세요', tabs, roadmapBooks(track.books, track.ordered))
      );
    }
    (course.groups || []).forEach(group => {
      const stages = el('div', 'rm-stages');
      group.stages.filter(s => s.books.length).forEach((s, order) => {
        // 갈래가 달라도 같은 단계는 같은 칸에 오도록 단계 이름으로 위치를 정함
        const stage = el('div', 'rm-stage rm-col-' + ((course.groups.length > 1 ? stageNames.indexOf(s.name) : order) + 1));
        stage.append(el('h4', '', s.label || s.name), roadmapBooks(s.books));
        stages.appendChild(stage);
      });
      $content.appendChild(panel(group.name, stages));
    });
    if (course.extra && course.extra.length) {
      const label = `연계 학습 추천 도서 ${course.extra.length}권 ${rm.extraOpen ? '−' : '+'}`;
      const toggle = el('button', 'rm-toggle', label);
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', rm.extraOpen);
      toggle.addEventListener('click', () => { rm.extraOpen = !rm.extraOpen; renderRoadmap(); });
      $content.appendChild(toggle);
      if (rm.extraOpen) $content.appendChild(panel('', roadmapBooks(course.extra)));
    }
  }

  // ===== 시리즈 탭 =====
  function setSeries(series) {
    state.series = series;
    state.query = '';
    $search.value = '';
    [...$tabs.querySelectorAll('.series-btn')].forEach(btn => {
      btn.classList.toggle('active', btn.dataset.series === series);
    });
    const $searchWrap = document.querySelector('.search-wrap');
    if (series === 'event') {
      document.getElementById('rm-title').hidden = true;
      document.getElementById('rm-view').hidden = true;
      $filters.style.display = 'none';
      if ($searchWrap) $searchWrap.style.display = 'none';
      renderEventContent();
      $noResult.style.display = 'none';
      return;
    }
    const isRoadmap = series === 'roadmap';
    document.getElementById('rm-title').hidden = !isRoadmap;
    if (!isRoadmap) document.getElementById('rm-view').hidden = true;
    $filters.classList.toggle('rm-courses', isRoadmap);
    if (isRoadmap) {
      if ($searchWrap) $searchWrap.style.display = 'none';
      renderRoadmap();
      $noResult.style.display = 'none';
      return;
    }
    if ($searchWrap) $searchWrap.style.display = '';
    renderFilters();
    renderContent();
    applySearchAndFilter();
  }

  // ===== 필터 =====
  function setFilter(categoryId) {
    state.filters[state.series] = categoryId;
    renderFilters();
    applySearchAndFilter();
  }

  // ===== 검색 + 필터 적용 =====
  function applySearchAndFilter() {
    const q = normalize(state.query);
    const activeFilter = state.series === 'standalone' ? 'all' : state.filters[state.series];
    let anyVisible = false;

    [...$content.querySelectorAll('.section')].forEach(section => {
      const catId = section.dataset.categoryId;
      const catMatch = activeFilter === 'all' || catId === activeFilter;
      if (!catMatch) { section.style.display = 'none'; return; }

      if (!q) {
        section.style.display = '';
        section.querySelectorAll('.card').forEach(c => c.style.display = '');
        updateCount(section, section.querySelectorAll('.card').length);
        anyVisible = true;
        return;
      }

      let matched = 0;
      section.querySelectorAll('.card').forEach(card => {
        const match = card.dataset.title.includes(q);
        card.style.display = match ? '' : 'none';
        if (match) matched++;
      });
      section.style.display = matched ? '' : 'none';
      updateCount(section, matched);
      if (matched) anyVisible = true;
    });

    $noResult.style.display = anyVisible ? 'none' : 'block';
  }

  // 섹션 제목 옆 '○권' 표시를 현재 보이는 도서 수로 갱신 (카드가 없는 이벤트 섹션은 제외)
  function updateCount(section, n) {
    const $count = section.querySelector('.section-count');
    if ($count && section.querySelector('.card')) $count.textContent = `${n}권`;
  }

  // ===== 모달 =====
  // 자료 버튼 왼쪽의 다운로드 아이콘
  const DOWNLOAD_ICON = '<svg class="icon-download" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M4 15v5h16v-5"/></svg>';

  const SAMPLE_URL = 'https://www.easyspub.co.kr/72_Menu/BoardWrite/PUB';
  function openModal(book) {
    setText(document.getElementById('modal-title'), book.title);
    // 입체 표지: 표지 이미지가 없는 책은 영역을 숨김
    const $cv = document.getElementById('modal-cover'), $cvImg = document.getElementById('modal-cover-img');
    // 출판사 홈페이지의 입체 표지가 있으면 그대로 보여주고, 없으면 평면 표지를 입체처럼 보이게 함
    $cv.classList.toggle('real', !!book.cover3d);
    $cv.style.display = (book.cover3d || book.cover) ? '' : 'none';
    $cvImg.src = book.cover3d || book.cover || '';
    $cvImg.alt = book.title;
    const $desc = document.getElementById('modal-desc');
    if (book.description) { setText($desc, book.description); $desc.style.display = ''; }
    else { $desc.textContent = ''; $desc.style.display = 'none'; }
    const setBtn = (id, label, url) => {
      const btn = document.getElementById(id);
      btn.innerHTML = DOWNLOAD_ICON;
      btn.append(url ? label : `${label} (준비 중)`);
      btn.classList.toggle('disabled', !url);
      if (url) btn.href = url; else btn.removeAttribute('href');
    };
    // 출간 소식 알림: 링크가 있는 책(출간 예정 도서)만 보임
    const $nt = document.getElementById('btn-notify');
    $nt.style.display = book.notifyUrl ? '' : 'none';
    if (book.notifyUrl) $nt.href = book.notifyUrl;
    // 견본 도서 신청: 출간 전(출간일이 오늘 이후)에는 '(준비 중)'으로 막아 둠
    const $sm = document.getElementById('btn-sample'), soon = isUpcoming(book);
    $sm.lastChild.textContent = soon ? '견본 도서 신청 (준비 중)' : '견본 도서 신청';
    $sm.classList.toggle('disabled', soon);
    if (soon) $sm.removeAttribute('href'); else $sm.href = SAMPLE_URL;
    // 본문 미리보기: 링크가 없는 책은 버튼을 숨김
    const $pv = document.getElementById('btn-preview');
    $pv.style.display = book.previewUrl ? '' : 'none';
    if (book.previewUrl) $pv.href = book.previewUrl;
    setBtn('btn-practice', '실습 자료', book.practice);
    setBtn('btn-lecture', '강의 자료', book.lecture);
    setBtn('btn-info', '판권/목차/표지', book.info);
    $overlay.classList.add('open');
    // 창을 열 때마다 스크롤을 맨 위로
    document.getElementById('modal-box').scrollTop = 0;
    document.getElementById('modal-desc').scrollTop = 0;
  }
  function closeModal() { $overlay.classList.remove('open'); }
  $overlay.addEventListener('click', e => { if (e.target === $overlay) closeModal(); });
  document.getElementById('modal-close').addEventListener('click', closeModal);

  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

  // ===== 교강사 카톡방 팝업 (오늘 하루 보지 않기 = 그날 숨김) =====
  const POPUP_KEY = 'easyspub_popup_hide';
  if (popup && popup.enabled && popup.link && popup.link.indexOf('REPLACE_ME') === -1
      && localStorage.getItem(POPUP_KEY) !== todayStr) {
    const $po = document.getElementById('popup-overlay');
    document.getElementById('popup-title').textContent = popup.title || '';
    document.getElementById('popup-text').textContent = popup.text || '';
    const $pl = document.getElementById('popup-link');
    $pl.href = popup.link;
    $pl.textContent = popup.buttonText || '입장하기';
    const closePopup = () => $po.classList.remove('open');
    document.getElementById('popup-x').addEventListener('click', closePopup);
    document.getElementById('popup-dismiss').addEventListener('click', () => {
      localStorage.setItem(POPUP_KEY, todayStr);
      closePopup();
    });
    $po.addEventListener('click', e => { if (e.target === $po) closePopup(); });
    $po.classList.add('open');
  }

  // ===== 이벤트 바인딩 =====
  $tabs.addEventListener('click', e => {
    const btn = e.target.closest('.series-btn[data-series]');
    if (btn) setSeries(btn.dataset.series);
  });
  $search.addEventListener('input', e => {
    state.query = e.target.value;
    applySearchAndFilter();
  });

  // ===== 마우스 드래그 가로 스크롤 (PC) =====
  // 터치는 네이티브 스크롤을 쓰므로 마우스일 때만 동작시킴
  function enableDragScroll(el) {
    let isDown = false, moved = false, startX = 0, startScroll = 0;
    el.addEventListener('pointerdown', e => {
      if (e.pointerType !== 'mouse') return;
      isDown = true; moved = false;
      startX = e.pageX; startScroll = el.scrollLeft;
    });
    el.addEventListener('pointermove', e => {
      if (!isDown) return;
      const dx = e.pageX - startX;
      if (Math.abs(dx) > 3) moved = true;
      el.scrollLeft = startScroll - dx;
    });
    const end = () => { isDown = false; };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointerleave', end);
    // 드래그한 경우 직후의 칩 클릭(필터 선택)은 무시
    el.addEventListener('click', e => {
      if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; }
    }, true);
  }
  enableDragScroll($filters);
  enableDragScroll($tabs);

  // ===== Top 버튼: 300px 이상 스크롤하면 표시, 클릭 시 맨 위로 =====
  const $top = document.getElementById('back-to-top');
  const toggleTop = () => $top.classList.toggle('visible', window.scrollY > 300);
  window.addEventListener('scroll', toggleTop, { passive: true });
  $top.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
  toggleTop();

  // ===== 초기 렌더 =====
  // 뉴스 페이지 등에서 ?series=doenda 처럼 들어오면 해당 탭으로 시작
  const _qs = new URLSearchParams(location.search).get('series');
  // 로드맵: data/roadmap.json 의 public 이 true 이거나, 테스트 주소(?roadmap=test)일 때만 메뉴 표시
  const roadmapOn = !!(roadmap && (roadmap.public || _test));
  if (roadmapOn) $tabs.querySelector('[data-series="roadmap"]').style.display = '';
  if (roadmapOn && (_test || _qs === 'roadmap')) setSeries('roadmap');
  else setSeries(['doit', 'doenda', 'standalone', 'event'].includes(_qs) ? _qs : 'doit');
})();
