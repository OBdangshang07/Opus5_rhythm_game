import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';

const routes: RouteRecordRaw[] = [
  { path: '/', name: 'home', component: () => import('@/views/HomeView.vue') },
  { path: '/auth', name: 'auth', component: () => import('@/views/AuthView.vue') },
  { path: '/songs', name: 'songs', component: () => import('@/views/SongSelectView.vue') },
  { path: '/tutorial', name: 'tutorial', component: () => import('@/views/TutorialView.vue') },
  { path: '/play', name: 'play', component: () => import('@/views/PlayView.vue') },
  { path: '/result', name: 'result', component: () => import('@/views/ResultView.vue') },
  { path: '/editor', name: 'editor', component: () => import('@/views/EditorView.vue') },
  { path: '/editor/:id', name: 'editor-edit', component: () => import('@/views/EditorView.vue') },
  { path: '/calibrate', name: 'calibrate', component: () => import('@/views/CalibrationView.vue') },
  { path: '/settings', name: 'settings', component: () => import('@/views/SettingsView.vue') },
  { path: '/leaderboard', name: 'leaderboard', component: () => import('@/views/LeaderboardView.vue') },
  { path: '/leaderboard/:chartId', name: 'leaderboard-chart', component: () => import('@/views/LeaderboardView.vue') },
  { path: '/social', name: 'social', component: () => import('@/views/SocialView.vue') },
  { path: '/:pathMatch(.*)*', redirect: '/' },
];

export const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
});
