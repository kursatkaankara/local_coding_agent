# Local Coding Agent

**Mac için yerel LLM ile çalışan, alt ajanlı (multi-agent) kodlama asistanı.**

Projeni seç, ne istediğini yaz: ajan dosyaları okur, kod yazar, komut çalıştırır, test eder. **Ultra** modunda bir planlayıcı işi parçalara böler, birden çok kodlayıcı alt ajan paralel çalışır, bir inceleyici sonucu test eder ve gerekirse düzeltme turu başlatır. Hepsi kendi Mac'inde, yerel modellerle — kodun dışarı çıkmaz, API ücreti yok.

## İndir ve kur

👉 **[Son sürümü indir (Releases)](https://github.com/kursatkaankara/local_coding_agent/releases/latest)**

### Tek komutla (önerilen)

```bash
curl -fsSL https://github.com/kursatkaankara/local_coding_agent/releases/latest/download/install-mac.sh | bash
```

Betik Mac'inin mimarisine (Apple Silicon / Intel) uygun sürümü indirir, `/Applications`'a kurar, macOS karantina işaretini kaldırır ve Ollama yoksa Homebrew ile kurar (`bash -s -- --no-ollama` ile bu adımı atlayabilirsin).

**Güncellemek için** aynı komutu yeniden çalıştır; eskisini kaldırmana gerek yok. Uygulama açıksa betik onu kapatır (bir ajan çalışıyorsa önce sorar), eski sürümün yerine yenisini koyar ve yeniden açar. Ayarların ve oturumların (`~/Library/Application Support/Local Coding Agent/`) olduğu gibi kalır.

### DMG ile

1. Releases sayfasından `Local-Coding-Agent-<sürüm>-arm64.dmg` (Apple Silicon) veya `-x64.dmg` (Intel) dosyasını indir.
2. DMG'yi aç, uygulamayı **Applications** klasörüne sürükle.
3. Uygulama noter onaylı olmadığından ilk açılışta macOS uyarır. **Sistem Ayarları → Gizlilik ve Güvenlik → Yine de Aç** de, ya da:

   ```bash
   xattr -dr com.apple.quarantine "/Applications/Local Coding Agent.app"
   ```

4. [Ollama](https://ollama.com/download)'yı kur ve çalıştır (`brew install ollama` da olur).
5. Uygulamayı aç. Kurulum sihirbazı LLM sunucusunu bulur, RAM'ine göre model önerir ve modeli uygulamanın içinden indirir.

## Neden bu kurulum? (optimal sistem)

| Katman | Seçim | Neden |
|---|---|---|
| LLM sunucusu | **Ollama** (varsayılan) | Kurulumu en kolay, model indirme/yönetme hazır, yerel araç çağırma (tool calling) desteği iyi, Apple Silicon'da Metal hızlandırma. |
| Alternatif | **LM Studio (MLX)** | Apple Silicon'da MLX modelleri çoğu zaman daha hızlı token üretir. Ayarlar → LLM sunucusu'ndan seçilir. llama.cpp ve OpenAI uyumlu diğer sunucular da çalışır. |
| Model | **qwen3-coder:30b** (32 GB+) | MoE (yalnızca ~3B parametre aktif) → hızlı; ajanlı kodlama ve araç kullanımı için eğitilmiş. |
| Uygulama | Electron + React | Yerel klasörlere erişim, terminal komutları, diff görüntüleme ve onay akışı tek pencerede. |

### RAM'e göre model önerisi

Sihirbaz bunu otomatik yapar; elle değiştirmek için **Ayarlar → Modeller**.

| RAM | Ana model | Bağlam | Paralel alt ajan |
|---|---|---|---|
| 8 GB | `qwen3:4b` | 16K | 1 |
| 16 GB | `qwen3:8b` | 16K | 1 |
| 24 GB | `gpt-oss:20b` | 32K | 2 |
| 32 GB | `qwen3-coder:30b` | 32K | 2 |
| 48–96 GB | `qwen3-coder:30b` | 64K | 3 |
| 128 GB+ | `gpt-oss:120b` (planlayıcı) + `qwen3-coder:30b` (alt ajanlar) | 64K | 3 |

Diğer seçenekler: `devstral:24b`, `qwen3:14b`, `qwen2.5-coder:7b`. Ayarlar → Modeller'de ayrı bir **Alt ajan modeli** seçerek planlayıcıyı büyük, işçileri küçük/hızlı modelle çalıştırabilirsin.

## Nasıl kullanılır

1. Sol üstten **Proje Aç** (⌘O) — mevcut bir klasör seç veya yeni klasör oluştur.
2. Alttaki kutuya isteğini yaz. Örnek: *"Bu projeye karanlık tema ekle"*, *"Express ile bir todo API'si yaz ve test et"*.
3. Mod seç:
   - **Ajan** — tek ana ajan; dosya okur/yazar/düzenler, komut çalıştırır, gerektiğinde `delegate` aracıyla paralel **keşif / kodlama / inceleme** alt ajanları başlatır. Günlük işler için.
   - **Ultra** — çok ajanlı orkestrasyon:
     1. **Planlayıcı** projeyi inceler, işi bağımlılıkları olan görevlere böler.
     2. **Kodlayıcı alt ajanlar** görevleri bağımlılık sırasına göre **paralel** yürütür (aynı dosyaya dokunan görevler otomatik sıralanır).
     3. **İnceleyici** değişiklikleri okur, build/test çalıştırır, onay veya ret verir.
     4. Ret varsa **düzeltme turu** (varsayılan en çok 2), sonra planlayıcı **özet** yazar.
4. Sağ panel: **Ajanlar** (her alt ajanın canlı çıktısı), **Değişiklikler** (oturumdaki tüm diff'ler), **Dosyalar**, **Görevler** (ajanın yapılacaklar listesi).
5. Her turun sonunda **Geri al** ile o turun tüm dosya değişikliklerini geri alabilirsin.

İpuçları:
- `/init` yazarsan ajan projeyi inceleyip bir `AGENTS.md` oluşturur. Sonraki oturumlarda bu dosya (ve `CLAUDE.md`, `.cursorrules` gibi dosyalar) otomatik bağlama eklenir.
- Uzun sohbetlerde bağlam dolunca eski araç çıktıları kırpılır, gerekirse konuşma otomatik özetlenir.

## İzinler ve güvenlik

| Mod | Davranış |
|---|---|
| **Her şeyi sor** | Her dosya değişikliği ve komut için onay ister (diff önizlemeli). |
| **Düzenlemeler otomatik** (varsayılan) | Proje içindeki dosya düzenlemeleri otomatik; komutlar için onay ister (salt okunur `ls`, `git status`, `cat` gibi komutlar hariç). |
| **Tam otomatik** | Onay sormaz (aşağıdaki korumalar hariç). |

Her modda geçerli: `rm -rf`, `sudo`, `git push --force`, `curl … | sh` gibi tehlikeli komutlar ve proje dışına yazma **her zaman** onay ister. Ayarlar → Güvenlik → **Komutları macOS sandbox içinde çalıştır** açılabilir: komutlar yalnızca proje klasörüne (ve paket önbelleklerine) yazabilir.

## Bellek (RAM) kullanımı

Model yalnızca kullanılırken RAM'de durur:

- Model **ilk istekte** belleğe yüklenir; uygulamayı açmak tek başına modeli yüklemez.
- Son yanıttan **10 dakika** sonra Ollama modeli RAM'den çıkarır. Süreyi **Ayarlar → Ajan → Model boşta kalınca bellekten çıkarılsın** ile değiştirebilirsin: hemen, 5 dk, 10 dk, 30 dk, 1 saat ya da uygulama kapanana kadar. Kısa süre RAM'i erken boşaltır ama bir sonraki istekte model birkaç saniyede yeniden yüklenir.
- **Uygulamayı kapatınca** (⌘Q ya da pencereyi kapatmak) bu uygulamanın kullandığı modeller bellekten hemen silinir; başka programların yüklediği modellere dokunulmaz. Bir ajan çalışıyorsa önce onay sorulur. Bu davranış aynı ayar sayfasından kapatılabilir.
- Uygulama beklenmedik şekilde kapanırsa (çökme, zorla kapatma) model, seçtiğin boşta kalma süresi dolunca yine kendiliğinden boşalır.
- Kenar çubuğunun altındaki **Bellekte:** satırı hangi modelin RAM'de olduğunu, ne kadar yer kapladığını ve ne zaman boşalacağını gösterir; yanındaki düğmeyle hemen boşaltabilirsin.

LM Studio kullanıyorsan bellek yönetimini LM Studio yapar (modelin "Auto-unload / TTL" ayarı).

## Performans ipuçları

Ollama'yı ortam değişkenleriyle hızlandırabilirsin (Ollama uygulamasını kapatıp terminalden başlat veya `launchctl setenv` kullan):

```bash
launchctl setenv OLLAMA_NUM_PARALLEL 2
```

```bash
launchctl setenv OLLAMA_FLASH_ATTENTION 1
```

```bash
launchctl setenv OLLAMA_KV_CACHE_TYPE q8_0
```

- `OLLAMA_NUM_PARALLEL` — aynı modele paralel istek sayısı; Ultra modunda alt ajanların gerçekten aynı anda çalışması için **Paralel alt ajan sayısı** ayarıyla eşit veya büyük olmalı.
- `OLLAMA_FLASH_ATTENTION=1` ve `OLLAMA_KV_CACHE_TYPE=q8_0` — bağlam belleğini yaklaşık yarıya indirir, daha uzun bağlam sığar.
- Ayarladıktan sonra Ollama'yı yeniden başlat.
- Bağlam penceresi (Ayarlar → Ajan) büyüdükçe bellek kullanımı artar. Model + bağlam RAM'e sığmazsa hız ciddi düşer; Etkinlik Monitörü'nde bellek baskısını izle.
- Apple Silicon'da LM Studio + MLX modelleri genelde daha hızlıdır: LM Studio'da modeli yükle, *Developer → Start Server* (port 1234), uygulamada Ayarlar → LLM sunucusu → **LM Studio (MLX)**.
- Ayarlar → Ajan → **Düşünme modu**: *Model varsayılanı* çoğu durumda iyidir; hız istiyorsan *Kapalı*.

## Sorun giderme

| Belirti | Çözüm |
|---|---|
| "Uygulama hasarlı / açılamıyor" | `xattr -dr com.apple.quarantine "/Applications/Local Coding Agent.app"` |
| Bağlantı göstergesi kırmızı | Ollama çalışıyor mu? `ollama serve` veya Ollama uygulamasını aç. Ayarlar → LLM sunucusu → **Bağlantıyı test et**. |
| Model araç çağırmıyor, sadece metin yazıyor | Ayarlar → Ajan → Araç çağırma: **Metin tabanlı** seç; ya da araç desteği güçlü bir model kullan (qwen3, qwen3-coder, gpt-oss). |
| Komut "bulunamadı" (`npm`, `python` …) | Uygulama giriş kabuğunun PATH'ini yükler; aracın `~/.zshrc` / `~/.zprofile` içinde PATH'e eklendiğinden emin ol, sonra uygulamayı yeniden aç. |
| Çok yavaş | Daha küçük model veya daha kısa bağlam seç, paralel ajan sayısını düşür, yukarıdaki Ollama ayarlarını uygula. |

Veriler (ayarlar, oturumlar, geri alma noktaları): `~/Library/Application Support/Local Coding Agent/`.

## Mimari

```
Electron ana süreç
├── CoreApp (ajan motoru)
│   ├── LLM sağlayıcıları: Ollama /api/chat (NDJSON) · OpenAI uyumlu /v1/chat/completions (SSE)
│   │   └── yerel araç çağırma yoksa: istem tabanlı araç çağırma (<tool_call>, Qwen XML, JSON)
│   ├── AgentRunner: akış, paralel araç yürütme, döngü algılama, bağlam sıkıştırma
│   ├── Team: delegate (alt ajanlar) · Ultra: plan → DAG yürütme → inceleme → düzeltme → özet
│   ├── Araçlar: list_dir, read_file, write_file, edit_file, delete_file, glob, grep,
│   │            run_command (arka plan süreçleri dahil), process_status, web_fetch, todo_write
│   └── Oturumlar, geri alma noktaları, izin/onay sistemi, macOS sandbox-exec
└── Yerel HTTP + WebSocket sunucusu (127.0.0.1, rastgele port, token korumalı)
    └── React arayüzü (Vite)
```

Aynı motor tarayıcıdan da kullanılabilir ("web modu"): `npm run build && npm run web` → `http://127.0.0.1:4317`.

## Geliştirme

```bash
npm ci
```

```bash
npm run build && npm start
```

```bash
npm run typecheck && npm test
```

```bash
npm run dist:mac
```

- `npm test` — sahte (mock) LLM sunucusuyla birim ve entegrasyon testleri (Ollama ve OpenAI API'leri, istem modu, onaylar, durdurma, paralel alt ajanlar, Ultra akışı, sıkıştırma, kalıcılık).
- `node scripts/ollama-e2e.mjs` — gerçek bir Ollama modeline karşı uçtan uca senaryolar (`OLLAMA_MODEL=qwen3:1.7b`). Entegrasyon hataları (API hatası, araç çağrısının çalışmaması, takılma) testi başarısız yapar; küçük modelin görevi yanlış çözmesi yalnızca uyarıdır (`E2E_STRICT=1` ile hataya çevrilir). CI'da ayrı bir iş akışıdır (**Real Ollama E2E**): ajan çekirdeği değişince çalışır, Actions sekmesinden başka bir modelle elle de başlatılabilir.
- `node scripts/ui-smoke.mjs <klasör>` — Playwright ile arayüz testi ve ekran görüntüleri.
- `npm run dist:mac` — `release/` altına `.dmg` ve `.zip` (arm64 + x64) üretir (macOS gerekir).

### Sürümler otomatik yayınlanır

Varsayılan dala uygulamayı etkileyen bir değişiklik (`src/`, `package.json`, paketleme ayarları…) gönderildiğinde GitHub Actions macOS üzerinde test eder, `.dmg`/`.zip` paketlerini üretir, paketlenmiş uygulamayı açıp dener, çıkışta modelin bellekten atıldığını doğrular ve **Releases'e yeni bir sürüm yayınlar**. Elle bir şey yapmak gerekmez.

- Sürüm numarası: `package.json`'daki sürüm son yayından yeniyse o kullanılır, değilse son sürümün yama numarası bir artırılır (1.0.1 → 1.0.2).
- Yalnızca belge veya CI değişikliği yeni sürüm oluşturmaz; testler ya da paketleme başarısız olursa yayın yapılmaz.
- Sürüm açıklaması `CHANGELOG.md`'deki ilgili bölümden, önceki sürümden bu yana yapılan commit'lerden ve `RELEASE_NOTES.md`'deki kurulum talimatlarından oluşur.
- Belirli bir sürüm numarasıyla yayınlamak için: **Actions → Build macOS app → Run workflow**, `release_tag` alanına ör. `v1.2.0` yaz.

## Lisans

MIT
