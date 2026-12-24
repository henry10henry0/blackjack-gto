// js/sidebar.js — 前端共用響應式 Sidebar 抽屜控制
const sidebar = document.getElementById('app-sidebar');
const backdrop = document.getElementById('sidebar-backdrop');
const btnOpen = document.getElementById('btn-sidebar-toggle');
const btnClose = document.getElementById('btn-sidebar-close');

function openSidebar() {
  sidebar?.classList.add('open');
  backdrop?.classList.add('open');
  document.body.classList.add('sidebar-open');
}

function closeSidebar() {
  sidebar?.classList.remove('open');
  backdrop?.classList.remove('open');
  document.body.classList.remove('sidebar-open');
}

btnOpen?.addEventListener('click', openSidebar);
btnClose?.addEventListener('click', closeSidebar);
backdrop?.addEventListener('click', closeSidebar);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeSidebar();
});

sidebar?.querySelectorAll('button.nav-item').forEach((btn) => {
  btn.addEventListener('click', closeSidebar);
});
