# Fork de iptv-org/iptv

Esta rama solo contiene la tarea que mantiene [`master`](../../tree/master) igual al repositorio oficial [iptv-org/iptv](https://github.com/iptv-org/iptv). Se ejecuta una vez al día.

- Listas de canales: [`master/streams`](../../tree/master/streams)
- Versión anterior del fork (marzo de 2023): [`backup-2023`](../../tree/backup-2023)

Para sincronizar a mano:

```bash
git pull --ff-only upstream master && git push origin master
```
