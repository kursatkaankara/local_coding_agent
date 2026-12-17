## Local Coding Agent — Mac için yerel, çok ajanlı kodlama asistanı

Yerel LLM (Ollama / LM Studio MLX) ile çalışan, alt ajanlar çalıştırabilen bir "vibe coding" uygulaması. Kodun ve konuşmaların bilgisayarından çıkmaz.

### v1.0.1'de yenilikler

Küçük yerel modellerle daha dayanıklı çalışma:

- **Sessizce biten turlar giderildi:** Model kullanamayacağı bir aracı çağırmaya çalıştığında (sunucu bu çağrıyı atıyor ve yanıt boş kalıyordu) artık modele kullanabileceği araçların listesi hatırlatılıyor.
- **Ultra modunda yedek yol:** Planlayıcı plan göndermeden susarsa ya da adım sınırını keşifle tüketirse, istek tek bir kodlayıcı görevi olarak yürütülüyor ve ekranda bir not gösteriliyor.
- **Boş tur uyarısı:** Hiç çıktı üretmeyen bir turda ne denenebileceğini söyleyen bir not çıkıyor.
- **Daha toleranslı dosya arama:** `/` ile başlayan ya da mutlak yol içeren arama desenleri kabul ediliyor; yanlış alana yazılan desen düzeltiliyor; olmayan klasörde arama yapılırsa açık bir hata mesajı veriliyor.

### İndir

| Mac'in | Dosya |
|---|---|
| Apple Silicon (M1/M2/M3/M4/M5) | `Local-Coding-Agent-<sürüm>-arm64.dmg` |
| Intel | `Local-Coding-Agent-<sürüm>-x64.dmg` |

`.zip` dosyaları aynı uygulamanın arşivlenmiş halidir (kurulum betiği bunları kullanır).

### Kurulum (tek komut — önerilen)

Terminal'e yapıştır; uygulamayı indirir, `/Applications`'a koyar, karantina işaretini kaldırır ve (yoksa) Homebrew ile Ollama'yı kurar:

```bash
curl -fsSL https://github.com/kursatkaankara/local_coding_agent/releases/latest/download/install-mac.sh | bash
```

Ollama'yı kurmasın istersen: `curl -fsSL …/install-mac.sh | bash -s -- --no-ollama`

### Elle kurulum (DMG)

1. Mac'ine uygun `.dmg` dosyasını indir, aç ve **Local Coding Agent**'ı **Applications** klasörüne sürükle.
2. Uygulama Apple tarafından noter onaylı (notarized) olmadığı için macOS ilk açılışta uyarı verir. İki çözümden biri:
   - **Sistem Ayarları → Gizlilik ve Güvenlik → "Yine de Aç"** düğmesine bas, veya
   - Terminal'de: `xattr -dr com.apple.quarantine "/Applications/Local Coding Agent.app"`
3. [Ollama](https://ollama.com/download)'yı kur (veya `brew install ollama`) ve çalıştır.
4. Uygulamayı aç → kurulum sihirbazı Mac'inin RAM'ine göre model önerir ve tek tıkla indirir.

### Önerilen modeller

| RAM | Model | Not |
|---|---|---|
| 8 GB | `qwen3:4b` | Basit görevler |
| 16 GB | `qwen3:8b` | 16 GB için en iyi denge |
| 24 GB | `gpt-oss:20b` | Hızlı MoE, iyi araç kullanımı |
| 32 GB+ | `qwen3-coder:30b` | Ajanlı kodlama için en iyi yerel seçim |
| 128 GB+ | `gpt-oss:120b` + `qwen3-coder:30b` alt ajanlar | En güçlü kurulum |

### Öne çıkanlar

- **Ajan modu**: tek ajan dosya okur/yazar, komut çalıştırır; gerektiğinde `delegate` ile paralel alt ajanlar (keşif / kodlama / inceleme) başlatır.
- **Ultra modu**: planlayıcı görevi parçalara böler → kodlayıcı alt ajanlar bağımlılık sırasına göre paralel çalışır → inceleyici test eder → gerekirse düzeltme turu → özet.
- Onaylı değişiklikler, diff önizleme, tur bazında **geri alma**, isteğe bağlı macOS sandbox.
- Ollama, LM Studio (MLX), llama.cpp ve OpenAI uyumlu tüm yerel sunucular.
