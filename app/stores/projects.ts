import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api, type Project, type SessionUser } from "~/lib/api";

export const useProjects = defineStore("projects", () => {
	const items = ref<Project[]>([]);
	const loading = ref(false);
	const loaded = ref(false);
	let inflight: Promise<void> | null = null;

	async function load() {
		if (inflight) return inflight;
		loading.value = true;
		inflight = (async () => {
			try {
				const { projects } = await api.get<{ projects: Project[] }>(
					"/projects",
				);
				items.value = projects;
				loaded.value = true;
			} finally {
				loading.value = false;
				inflight = null;
			}
		})();
		return inflight;
	}

	async function ensureLoaded() {
		if (loaded.value) return;
		return load();
	}

	async function create(input: {
		key: string;
		name: string;
		description?: string;
		color?: string;
		icon?: string;
		repoUrl?: string;
		productionUrl?: string;
		memberIds?: string[];
	}) {
		const { project } = await api.post<{ project: Project }>(
			"/projects",
			input,
		);
		items.value.unshift(project);
		return project;
	}

	type ProjectDetail = {
			project: Project;
			members: Array<
				Pick<
					SessionUser,
					"id" | "name" | "handle" | "email" | "avatarUrl" | "accentColor" | "role"
				> & { joinedAt: string }
			>;
		};
	const TTL_MS = 30_000;
	const detailCache = new Map<string, { at: number; data: ProjectDetail }>();

	async function get(idOrKey: string, { force }: { force?: boolean } = {}) {
		const k = idOrKey.toUpperCase();
		const hit = detailCache.get(k);
		if (!force && hit && Date.now() - hit.at < TTL_MS) return hit.data;
		const data = await api.get<ProjectDetail>(`/projects/${idOrKey}`);
		detailCache.set(k, { at: Date.now(), data });
		return data;
	}

	function invalidate(idOrKey?: string) {
		if (idOrKey) detailCache.delete(idOrKey.toUpperCase());
		else detailCache.clear();
	}

	const active = computed(() => (key: string) =>
		items.value.find((p) => p.key === key.toUpperCase()) ?? null,
	);

	return { items, loading, loaded, load, ensureLoaded, create, get, invalidate, active };
});
