# Курс C++

[Открыть курс](https://natimys.github.io/cpp-course/) · [Исходная Wiki](https://github.com/natimys/cpp-course/wiki)

Сайт собран на Astro и Starlight. Материалы курса находятся в `src/content/docs/`, порядок разделов — в `astro.config.mjs`. Исходные скрипты установки находятся в `scripts/`.

## Локальная разработка

Требуется Node.js 24 и npm:

```sh
npm ci
npm run dev
```

Проверить сборку и ссылки:

```sh
npm run build
node --test tests/test_clangd_preparation.mjs tests/test_compiler_preparation.mjs
python3 -m unittest discover -s tests -v
```

Перед `npm run dev` и `npm run build` автоматически подготавливаются закреплённые версии clangd, заголовков и компилятора Clang в `public/lsp/` и `public/cpp-compiler/toolchain/`. Хеши исходных данных проверяются; генерируемые файлы не хранятся в Git. Для первой загрузки и восстановления повреждённых файлов нужен доступ к сети. Загрузка пользовательского кода на эти источники не требуется: готовый сайт отдаёт исполняемые файлы со своего домена. Ссылки на опубликованные файлы WasmBolt не являются неизменяемыми: при изменении upstream закреплённые хеши нужно обновлять осознанно.

## Компонент компилятора

`src/components/Compiler.astro` встраивает Monaco и браузерный clangd для диагностики и дополнений. Его worker и runtime находятся в `public/lsp/`; при сборке они попадают на сайт под его base path. Для clangd нужны WebAssembly threads и cross-origin isolation (на GitHub Pages её обеспечивает service worker). Заголовки clangd соответствуют Emscripten и могут отличаться от заголовков отдельного компилятора. Данные и исходный код пользователя не отправляются на сервер курса для диагностики. Подробности об источниках и лицензиях — в `public/lsp/README.md`.

После изменений в ветке `main` GitHub Actions автоматически собирает и публикует сайт на GitHub Pages. Wiki остаётся отдельным архивом: дальнейшие изменения нужно вносить в `src/content/docs/`.
