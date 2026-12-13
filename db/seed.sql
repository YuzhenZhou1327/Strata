-- NEXTCAREER DEMO DATA ONLY — 完全虚构，不对应任何真实个人、公司或项目。
-- 仅允许通过 NEXTCAREER_DEMO_SEED=1 在 nextcareer_demo 数据库中显式执行。
-- Alex · AI 产品经理：人物、简历、素材、问答、岗位与 AI 回复均为直接虚构。

INSERT INTO jobs (id, title, company, location, salary_min, salary_max, currency, source, source_url, description, posted_at, collected_at, dedup_key) VALUES
('10000000-0000-4000-8000-000000000001', 'AI 产品经理（Agent 评测）', '北辰智联', '上海', 30000, 45000, 'CNY', 'demo', 'https://demo.invalid/jobs/agent-evaluation', '虚构岗位：设计 Agent 任务集、评估工具调用成功率，并与工程团队迭代评测流程。', '2026-11-01', '2026-11-02T01:00:00Z', 'demo-job-agent-evaluation'),
('10000000-0000-4000-8000-000000000002', '数据产品经理（指标体系）', '云杉智能', '远程', 28000, 42000, 'CNY', 'demo', 'https://demo.invalid/jobs/data-metrics', '虚构岗位：梳理业务指标口径，建设评测看板与异常预警机制。', '2026-11-02', '2026-11-03T01:00:00Z', 'demo-job-data-metrics')
ON CONFLICT (dedup_key) DO NOTHING;

INSERT INTO materials (id, project, title, role, duration, capability_l1, capability_l2, tags, facets, metrics, content, attachments, others, updated_at) VALUES
('10000000-0000-4000-8000-000000000101', '虚构 Agent 评测项目', '搭建多模型任务评测框架', 'AI 产品经理', '2025.01–2025.06', 'AI 产品', 'Agent 评测', '{"虚构演示","Agent评测"}', '{"AI 产品","演示"}', '虚构成果：将人工抽检时间缩短 40%', '## 背景
虚构团队需要比较不同模型在工具调用任务上的稳定性。

## 过程
设计 30 个虚构任务，统一记录成功率、延迟与人工复核结果，建立每周评测节奏。

## 结果
形成可复用评测模板，虚构团队抽检时间缩短 40%。', '[]', NULL, '2026-11-02T08:00:00Z')
ON CONFLICT (id) DO NOTHING;

INSERT INTO preferences (id, industries, roles, locations, salary_min, keywords_include, keywords_exclude, background_text, updated_at) VALUES
('10000000-0000-4000-8000-000000000201', '{"人工智能","演示行业"}', '{"AI 产品经理","数据产品经理"}', '{"上海","远程"}', 25000, '{"Agent","评测","指标体系"}', '{"驻场","外包"}', 'Alex 是虚构的 AI 产品经理，曾负责虚构的 Agent 评测与指标体系建设，擅长把模型能力转化为可验证的产品流程。', '2026-11-02T08:00:00Z')
ON CONFLICT (id) DO NOTHING;

INSERT INTO interview_questions (id, category, question, answer_draft, linked_material_id, confidence, updated_at) VALUES
('10000000-0000-4000-8000-000000000301', '项目深挖', '请介绍你是如何设计 Agent 评测任务的？', '虚构回答：先按任务复杂度分层，再统一记录成功率、延迟和人工复核结果，最后根据失败样例迭代提示词与工具描述。', '10000000-0000-4000-8000-000000000101', 4, '2026-11-03T08:00:00Z'),
('10000000-0000-4000-8000-000000000302', '技术概念', '为什么模型评测不能只看平均成功率？', '虚构回答：还需要观察失败类型、长尾任务、延迟和人工复核成本，避免平均数掩盖高风险场景。', NULL, NULL, '2026-11-03T08:00:00Z')
ON CONFLICT (id) DO NOTHING;

INSERT INTO conversations (id, provider, model, context_selection, created_at, updated_at) VALUES
('10000000-0000-4000-8000-000000000401', 'fake-provider', 'fake-demo-model', '{"includePreferences":true,"resumeId":"10000000-0000-4000-8000-000000000201","materialIds":["10000000-0000-4000-8000-000000000101"],"jobIds":[]}', '2026-11-03T08:00:00Z', '2026-11-03T08:05:00Z')
ON CONFLICT (id) DO NOTHING;

INSERT INTO messages (id, conversation_id, role, content, status, created_at, completed_at) VALUES
('10000000-0000-4000-8000-000000000501', '10000000-0000-4000-8000-000000000401', 'user', '请把我的 Agent 评测经历整理成面试回答。', 'done', '2026-11-03T08:00:00Z', '2026-11-03T08:00:00Z'),
('10000000-0000-4000-8000-000000000502', '10000000-0000-4000-8000-000000000401', 'assistant', '虚构 AI 回复：可以从任务分层、指标设计和失败复盘三个部分展开，并明确哪些成果属于虚构演示。', 'done', '2026-11-03T08:05:00Z', '2026-11-03T08:05:00Z')
ON CONFLICT (id) DO NOTHING;
