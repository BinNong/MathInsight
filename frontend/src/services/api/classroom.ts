import { client } from './client'

export type ClassroomRole = 'teacher' | 'student'
export type ClassroomItemKind = 'module' | 'topic'

export interface ClassroomItem {
  kind: ClassroomItemKind
  ref_id: string
  label: string
  target: number
}

export interface ClassroomItemProgress extends ClassroomItem {
  value: number
  accuracy: number | null
  completed: boolean
}

export interface AssignmentProgress {
  completed: boolean
  items: ClassroomItemProgress[]
}

export interface ClassroomSummary {
  id: number
  name: string
  description: string
  join_code: string | null
  owner_id: number
  owner_username: string
  my_role: ClassroomRole
  student_count: number
  assignment_count: number
  created_at: string
}

export interface ClassroomAssignment {
  id: number
  class_id: number
  title: string
  description: string
  due_at: string | null
  created_at: string
  items: ClassroomItem[]
  progress?: AssignmentProgress
}

export interface ClassroomDetail {
  class: ClassroomSummary
  role: ClassroomRole
  assignments: ClassroomAssignment[]
}

export interface ClassroomStudent {
  id: number
  username: string
  joined_at: string
  updated_at: string | null
  completed_assignments: number
  total_assignments: number
  average_accuracy: number | null
  answered_total: number
  assignment_status: Record<string, boolean>
}

export interface ClassroomAssignmentSummary {
  id: number
  title: string
  due_at: string | null
  completed_count: number
  student_count: number
  completion_rate: number
}

export interface HeatmapCell {
  answered: number
  accuracy: number | null
  completed: boolean
}

export interface HeatmapTopic {
  id: string
  label: string
  target: number
}

export interface ClassroomAnalytics {
  class: ClassroomSummary
  summary: {
    student_count: number
    assignment_count: number
    average_completion_rate: number
    average_accuracy: number | null
  }
  students: ClassroomStudent[]
  assignments: ClassroomAssignmentSummary[]
  heatmap: {
    topics: HeatmapTopic[]
    rows: { student_id: number; username: string; cells: Record<string, HeatmapCell> }[]
  }
  weak_topics: {
    id: string
    label: string
    accuracy: number
    answered_students: number
    student_count: number
  }[]
}

export interface WeeklyReportDaily {
  date: string
  attempts: number
  correct: number
  accuracy: number | null
  active_students: number
}

export interface WeeklyReportTopic {
  id: string
  label: string
  attempts: number
  correct: number
  accuracy: number | null
}

export interface WeeklyReportStudent {
  id: number
  username: string
  attempts: number
  correct: number
  accuracy: number | null
  active_days: number
  last_active_at: string | null
}

export interface ClassroomWeeklyReport {
  class: ClassroomSummary
  range: {
    start: string
    end: string
    days: number
  }
  summary: {
    student_count: number
    active_students: number
    attempts: number
    correct: number
    accuracy: number | null
    prev_attempts: number
    prev_accuracy: number | null
    attempts_delta: number
    accuracy_delta: number | null
  }
  daily: WeeklyReportDaily[]
  topics: WeeklyReportTopic[]
  weak_topics: WeeklyReportTopic[]
  students: WeeklyReportStudent[]
  assignments: ClassroomAssignmentSummary[]
  generated_at: string
}

export interface JoinClassResult {
  class: ClassroomSummary
  already_member: boolean
}

export interface CreateAssignmentPayload {
  title: string
  description?: string
  due_at?: string | null
  items: ClassroomItem[]
}

interface ApiEnvelope<T> {
  success: boolean
  data: T
  error?: string
}

const API_BASE = '/classroom'

export const classroomApi = {
  async listClasses(): Promise<ApiEnvelope<ClassroomSummary[]>> {
    const response = await client.get(`${API_BASE}/classes`)
    return response.data
  },

  async createClass(payload: {
    name: string
    description?: string
  }): Promise<ApiEnvelope<ClassroomSummary>> {
    const response = await client.post(`${API_BASE}/classes`, payload)
    return response.data
  },

  async joinClass(code: string): Promise<ApiEnvelope<JoinClassResult>> {
    const response = await client.post(`${API_BASE}/classes/join`, { code })
    return response.data
  },

  async getClass(classId: number | string): Promise<ApiEnvelope<ClassroomDetail>> {
    const response = await client.get(`${API_BASE}/classes/${classId}`)
    return response.data
  },

  async getAnalytics(classId: number | string): Promise<ApiEnvelope<ClassroomAnalytics>> {
    const response = await client.get(`${API_BASE}/classes/${classId}/analytics`)
    return response.data
  },

  async getWeeklyReport(classId: number | string): Promise<ApiEnvelope<ClassroomWeeklyReport>> {
    const response = await client.get(`${API_BASE}/classes/${classId}/weekly-report`)
    return response.data
  },

  async createAssignment(
    classId: number | string,
    payload: CreateAssignmentPayload
  ): Promise<ApiEnvelope<ClassroomAssignment>> {
    const response = await client.post(`${API_BASE}/classes/${classId}/assignments`, payload)
    return response.data
  },

  async updateAssignment(
    classId: number | string,
    assignmentId: number,
    payload: CreateAssignmentPayload
  ): Promise<ApiEnvelope<ClassroomAssignment>> {
    const response = await client.patch(
      `${API_BASE}/classes/${classId}/assignments/${assignmentId}`,
      payload
    )
    return response.data
  },

  async deleteAssignment(
    classId: number | string,
    assignmentId: number
  ): Promise<ApiEnvelope<{ id: number; deleted: boolean }>> {
    const response = await client.delete(
      `${API_BASE}/classes/${classId}/assignments/${assignmentId}`
    )
    return response.data
  },

  async removeStudent(
    classId: number | string,
    userId: number
  ): Promise<ApiEnvelope<{ id: number; removed: boolean }>> {
    const response = await client.delete(`${API_BASE}/classes/${classId}/members/${userId}`)
    return response.data
  },

  async regenerateJoinCode(classId: number | string): Promise<ApiEnvelope<ClassroomSummary>> {
    const response = await client.post(`${API_BASE}/classes/${classId}/regenerate-code`)
    return response.data
  },

  async exportCsv(classId: number | string): Promise<Blob> {
    const response = await client.get(`${API_BASE}/classes/${classId}/export.csv`, {
      responseType: 'blob',
    })
    return response.data as Blob
  },
}
