import type { Annotation, Project } from '@/lib/bindings'

export const mockProject: Project = {
  id: 'test-project-id',
  name: 'Test Project',
  projectDir: '/tmp/test-project',
  videoPath: '/tmp/test-video.mp4',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  syncOffsetMs: 0,
  driftRate: 1.0,
  schemePath: null,
  lastVideoTime: 0,
  lastZoom: 100,
  author: null,
  description: null,
  keywords: null,
  trackingEpoch: 0,
}

export const mockAnnotation: Annotation = {
  id: 'test-annotation-id',
  projectId: 'test-project-id',
  startFrame: 100,
  endFrame: 200,
  label: 'Test Annotation',
  category: 'Test Category',
  subcategory: null,
  notes: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  coderId: 'test-coder',
  schemeVersion: '1.0.0',
  qualifiers: [],
  team: null,
  clipPath: null,
}
