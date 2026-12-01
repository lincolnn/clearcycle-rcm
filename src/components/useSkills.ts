import { useCallback, useEffect, useState } from "react";

export interface SkillRating {
  message_id: string;
  rating: number;
  timestamp: string;
}

export interface Skill {
  id: string;
  agent_id: string;
  name: string;
  version: number;
  status: "active" | "deprecated" | "pending_review";
  trigger_keywords: string[];
  instruction: string;
  example_q: string;
  example_a: string;
  created_at: string;
  created_by: "seed" | "agent" | "refined";
  refined_from: string | null;
  uses: number;
  ratings: SkillRating[];
  avg_rating: number | null;
  last_used: string | null;
  last_refined: string | null;
}

export interface EditableSkillFields {
  name?: string;
  status?: Skill["status"];
  trigger_keywords?: string[];
  instruction?: string;
  example_q?: string;
  example_a?: string;
}

export function useSkillsList() {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [agents, setAgents] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/skills");
      const d = await r.json();
      setSkills(d.skills ?? []);
      setAgents(d.agents ?? []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { skills, agents, loading, refresh };
}

export function useSkillDetail(agent_id: string | null, skill_id: string | null) {
  const [skill, setSkill] = useState<Skill | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async () => {
    if (!agent_id || !skill_id) {
      setSkill(null);
      return;
    }
    setLoading(true);
    try {
      const r = await fetch(`/api/skills/${agent_id}/${skill_id}`);
      if (r.ok) setSkill(await r.json());
      else setSkill(null);
    } finally {
      setLoading(false);
    }
  }, [agent_id, skill_id]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const save = useCallback(
    async (patch: EditableSkillFields): Promise<boolean> => {
      if (!agent_id || !skill_id) return false;
      setSaving(true);
      try {
        const r = await fetch(`/api/skills/${agent_id}/${skill_id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (!r.ok) return false;
        await refresh();
        return true;
      } finally {
        setSaving(false);
      }
    },
    [agent_id, skill_id, refresh]
  );

  return { skill, loading, saving, save, refresh };
}
