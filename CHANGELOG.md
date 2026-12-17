# Değişiklik günlüğü

Her sürümün kısa, kullanıcıya dönük açıklaması. Varsayılan dala uygulamayı etkileyen bir değişiklik
gönderildiğinde CI otomatik olarak yeni bir sürüm yayınlar; sürümün açıklaması buradaki ilgili
bölümden ve o sürümdeki commit'lerden oluşturulur.

## 1.0.1

**Bellek (RAM) yönetimi**
- Model artık yalnızca kullanılırken bellekte: son yanıttan **10 dakika** sonra Ollama modeli RAM'den çıkarır (önceden 30 dakikaydı). Süre Ayarlar → Ajan'dan seçilebilir: hemen, 5 dk, 10 dk, 30 dk, 1 saat ya da uygulama kapanana kadar.
- **Uygulama kapanınca** bu uygulamanın kullandığı modeller bellekten hemen silinir (başka programların yüklediği modellere dokunulmaz). Ayarlardan kapatılabilir.
- Pencereyi kapatmak artık uygulamadan çıkar; bir ajan çalışıyorsa önce onay sorulur.
- Kenar çubuğunda **"Bellekte:"** satırı: hangi modelin RAM'de olduğu, ne kadar yer kapladığı ve ne zaman boşalacağı görünür; tek tıkla hemen boşaltılabilir.

**Küçük modellerle daha dayanıklı çalışma**
- Model kullanamayacağı bir aracı çağırdığında yanıt sessizce boş kalıyordu; artık modele kullanabileceği araçlar hatırlatılıyor.
- Ultra modunda planlayıcı plan göndermeden susarsa ya da adım sınırını keşifle tüketirse istek tek bir kodlayıcı görevi olarak yürütülüyor.
- Hiç çıktı üretmeyen bir turda ne denenebileceğini söyleyen bir not gösteriliyor.
- Dosya aramada `/` ile başlayan veya mutlak desenler kabul ediliyor, yanlış alana yazılan desen düzeltiliyor, olmayan klasör için açık hata veriliyor.

## 1.0.0

İlk sürüm: Ollama / LM Studio (MLX) ile yerel çalışan, Ajan ve Ultra (planlayıcı + paralel alt ajanlar + inceleyici) modlu Mac kodlama asistanı.
