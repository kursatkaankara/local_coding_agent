import os from 'node:os';

export interface CatalogModel {
  name: string;
  label: string;
  sizeGB: number;
  minRamGB: number;
  description: string;
}

/** Curated Ollama models that handle tool calling well. */
export const MODEL_CATALOG: CatalogModel[] = [
  { name: 'qwen3-coder:30b', label: 'Qwen3-Coder 30B (MoE)', sizeGB: 19, minRamGB: 32, description: 'Ajanlı kodlama için en iyi yerel denge. MoE (3B aktif) olduğu için hızlı. 32 GB+ RAM önerilir.' },
  { name: 'gpt-oss:20b', label: 'gpt-oss 20B (MoE)', sizeGB: 14, minRamGB: 24, description: 'Güçlü akıl yürütme ve araç kullanımı, hızlı MoE. 24 GB+ RAM.' },
  { name: 'devstral:24b', label: 'Devstral 24B', sizeGB: 14, minRamGB: 32, description: 'Yazılım mühendisliği ajanları için eğitilmiş model. Yoğun (dense), daha yavaş.' },
  { name: 'qwen3:14b', label: 'Qwen3 14B', sizeGB: 9.3, minRamGB: 24, description: 'Dengeli genel model, iyi araç kullanımı.' },
  { name: 'qwen3:8b', label: 'Qwen3 8B', sizeGB: 5.2, minRamGB: 16, description: '16 GB Mac için en iyi seçim. Araç kullanımı iyi.' },
  { name: 'qwen2.5-coder:7b', label: 'Qwen2.5-Coder 7B', sizeGB: 4.7, minRamGB: 12, description: 'Kod odaklı küçük model.' },
  { name: 'qwen3:4b', label: 'Qwen3 4B', sizeGB: 2.6, minRamGB: 8, description: '8 GB Mac için. Basit görevler.' },
  { name: 'gpt-oss:120b', label: 'gpt-oss 120B (MoE)', sizeGB: 65, minRamGB: 96, description: 'En güçlü yerel seçenek; 96-128 GB RAM gerekir.' },
];

export interface Recommendation {
  ramGB: number;
  model: string;
  workerModel: string;
  contextLength: number;
  maxParallelAgents: number;
  note: string;
}

export function totalRamGB(): number {
  return Math.round(os.totalmem() / 1024 ** 3);
}

export function recommend(ramGB = totalRamGB()): Recommendation {
  if (ramGB >= 128) {
    return { ramGB, model: 'gpt-oss:120b', workerModel: 'qwen3-coder:30b', contextLength: 65536, maxParallelAgents: 3,
      note: 'Planlayıcı için gpt-oss:120b, alt ajanlar için hızlı qwen3-coder:30b.' };
  }
  if (ramGB >= 48) {
    return { ramGB, model: 'qwen3-coder:30b', workerModel: '', contextLength: 65536, maxParallelAgents: 3,
      note: 'Tüm ajanlar qwen3-coder:30b kullanır (tek model bellekte kalır, geçiş yok).' };
  }
  if (ramGB >= 32) {
    return { ramGB, model: 'qwen3-coder:30b', workerModel: '', contextLength: 32768, maxParallelAgents: 2,
      note: 'qwen3-coder:30b 32 GB\'a sığar; diğer büyük uygulamaları kapatman iyi olur.' };
  }
  if (ramGB >= 24) {
    return { ramGB, model: 'gpt-oss:20b', workerModel: '', contextLength: 32768, maxParallelAgents: 2,
      note: 'gpt-oss:20b hızlı ve araç kullanımında iyi.' };
  }
  if (ramGB >= 16) {
    return { ramGB, model: 'qwen3:8b', workerModel: '', contextLength: 16384, maxParallelAgents: 1,
      note: '16 GB için 8B model. Paralel ajan sayısı 1 (bellek için).' };
  }
  return { ramGB, model: 'qwen3:4b', workerModel: '', contextLength: 16384, maxParallelAgents: 1,
    note: 'Düşük RAM: küçük model. Karmaşık görevlerde zorlanabilir.' };
}
